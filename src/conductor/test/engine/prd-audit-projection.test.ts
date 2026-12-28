// Covers: task:1, task:3, task:4, task:5, task:10, task:11
// Covers: task:2
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildPrdAuditAssignment,
  PRD_AUDIT_PROJECTION_VERSION,
  selectPrdAuditAssignment,
  type PrdAuditProjectionLimits,
} from '../../src/engine/prd-audit-projection.js';
import { buildPrdAuditProjection } from '../../src/engine/prd-audit-projection-runtime.js';

const execFileAsync = promisify(execFile);
const directories: string[] = [];

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'prd-audit-projection-'));
  directories.push(root);
  const git = async (...args: string[]) => execFileAsync('git', ['-C', root, ...args]);

  await execFileAsync('git', ['init', '-b', 'main', root]);
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'user.name', 'Test User');
  await mkdir(join(root, '.docs', 'plans'), { recursive: true });
  await mkdir(join(root, '.docs', 'stories'), { recursive: true });
  await mkdir(join(root, '.docs', 'specs'), { recursive: true });
  await mkdir(join(root, '.docs', 'coherence'), { recursive: true });
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(join(root, 'src.ts'), 'export const version = 1;\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  await git('checkout', '-b', 'feature/audit-fixture');

  await writeFile(
    join(root, '.pipeline', 'engine-state.json'),
    JSON.stringify({
      feature_desc: 'audit-fixture',
      activePlanPath: '.docs/plans/audit-fixture.md',
    }),
  );
  await writeFile(
    join(root, '.docs', 'plans', 'audit-fixture.md'),
    `# Implementation Plan: Audit fixture

**Stories:** .docs/stories/audit-fixture.md

## Technical Approach

Audit the feature requirements against the delivered source.

### Task task-a: Preserve the documented outcome

**Story:** Story alpha.1
**Files:** src.ts
**Done when:**
- The published behavior preserves the documented outcome.

### Task task-b: Preserve the negative obligation

**Story:** Story beta.2
**Files:** src.ts
**Done when:**
- The published behavior reports the documented gap.
- The report remains attributable to Story beta.2.
`,
  );
  await writeFile(
    join(root, '.docs', 'stories', 'audit-fixture.md'),
    `# Stories

## Story alpha.1: Preserve obligations

### Happy Path
- Given the feature is audited, when its source meets the documented behavior, then the audit can pass.

### Negative Paths
- Given the feature omits the documented behavior, when its source is audited, then the audit reports the gap.

## Story beta.2: Preserve negative obligations

### Happy Path
- Given the audit receives documented evidence, when the negative obligation is satisfied, then the audit retains its attribution.

### Negative Paths
- Given the negative obligation is omitted, when the audit evaluates the feature, then the audit reports the attributable gap.
`,
  );
  await writeFile(
    join(root, '.docs', 'specs', 'audit-fixture.md'),
    `# PRD

## Goals
- Preserve the documented outcome.

## Non-Goals
- Do not broaden unrelated behavior.

## In Scope
- Bounded evidence for the active audit.

## Out of Scope
- Replacing the reviewer contract.

## Functional Requirements
- FR-7: The audit preserves the documented outcome.
- **FR-9:** The audit retains bolded requirement syntax.
`,
  );
  await writeFile(
    join(root, '.docs', 'specs', '2026-09-30-audit-fixture.md'),
    `# Supplemental PRD

## Functional Requirements
- FR-8: The audit retains every applicable PRD source.
`,
  );
  await writeFile(
    join(root, '.docs', 'coherence', 'audit-fixture.md'),
    `# Coherence

| Row Class | Id | Cited Ids | Verdict | Quote |
| --- | --- | --- | --- | --- |
| fr | FR-7 | story-alpha.1 | covered | Preserve the documented outcome. |
| story | story-alpha.1 | task-a | covered | Preserve obligations. |
`,
  );
  await writeFile(
    join(root, '.pipeline', 'accepted-widenings.json'),
    JSON.stringify({
      version: 2,
      feature: { version: 1, repository: 'fixture-repository', feature: 'audit-fixture' },
      decisions: [
        {
          id: 'decision-1',
          criterion: 'NC.1',
          authority: 'accept',
          rationale: 'The original scope was explicitly accepted.',
          operator: 'operator@example.test',
          revision: 1,
          originalSource: {
            id: 'prd-audit:NC.1',
            snapshot: 'The original reviewer found a scope observation.',
          },
          originalCaseId: 'case-1',
        },
      ],
    }),
  );
  await writeFile(join(root, 'src.ts'), 'export const version = 2;\n');
  await git('add', '.');
  await git('commit', '-m', 'feature change');
  return root;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('PRD-audit feature projection', () => {
  // Covers: S4.1, S4.2
  it('assigns only shared dependent criteria and reopens every criterion tied to a changed requirement', () => {
    const assignment = buildPrdAuditAssignment(
      [
        {
          id: 'Salpha.1',
          storyId: 'alpha',
          kind: 'happy',
          text: 'first sealed criterion',
          requirementAssociations: [{ path: 'prd.md', requirementId: 'FR-1' }],
        },
        {
          id: 'Salpha.2',
          storyId: 'alpha',
          kind: 'negative',
          text: 'second sealed criterion',
          requirementAssociations: [{ path: 'prd.md', requirementId: 'FR-1' }],
        },
        {
          id: 'Sbeta.1',
          storyId: 'beta',
          kind: 'happy',
          text: 'independent sealed criterion',
          requirementAssociations: [{ path: 'prd.md', requirementId: 'FR-2' }],
        },
      ],
      [
        { id: 'task-alpha', storyIds: ['alpha'], doneWhen: ['shared evidence'] },
        { id: 'task-beta', storyIds: ['beta'], doneWhen: ['independent evidence'] },
      ],
    );
    const sharedTaskEvidence = assignment.units[0]!.dependencies.find(
      (reference) => reference.kind === 'task-evidence',
    );
    const sharedRequirement = assignment.units[0]!.dependencies.find((reference) => reference.kind === 'requirement');
    if (!sharedTaskEvidence || !sharedRequirement) throw new Error('fixture assignment is incomplete');

    expect(selectPrdAuditAssignment(assignment, [sharedTaskEvidence])).toEqual({
      kind: 'scoped',
      assignedCriterionIds: ['Salpha.1', 'Salpha.2'],
      retainedCriterionIds: ['Sbeta.1'],
    });
    expect(selectPrdAuditAssignment(assignment, [sharedRequirement])).toEqual({
      kind: 'scoped',
      assignedCriterionIds: ['Salpha.1', 'Salpha.2'],
      retainedCriterionIds: ['Sbeta.1'],
    });
  });

  // Covers: S4.3
  it('widens audit scope when dependency evidence cannot be mapped to the engine inventory', () => {
    const assignment = buildPrdAuditAssignment(
      [{ id: 'Salpha.1', storyId: 'alpha', kind: 'happy', text: 'sealed', requirementAssociations: [] }],
      [{ id: 'task-alpha', storyIds: ['alpha'], doneWhen: ['evidence'] }],
    );
    expect(
      selectPrdAuditAssignment(assignment, [{ kind: 'requirement', path: '', requirementId: 'FR-unknown' }]),
    ).toEqual({
      kind: 'full',
      reason: 'unmappable-dependency',
    });
    expect(selectPrdAuditAssignment({ version: 1, units: [] }, [])).toEqual({
      kind: 'full',
      reason: 'invalid-assignment',
    });
  });

  // Covers: task:10
  it('widens when a well-formed changed dependency is absent from the current inventory', () => {
    const assignment = buildPrdAuditAssignment(
      [{ id: 'Salpha.1', storyId: 'alpha', kind: 'happy', text: 'sealed', requirementAssociations: [] }],
      [{ id: 'task-alpha', storyIds: ['alpha'], doneWhen: ['evidence'] }],
    );
    expect(
      selectPrdAuditAssignment(assignment, [
        { kind: 'task-evidence', taskId: 'task-removed', digest: `sha256:${'a'.repeat(64)}` },
      ]),
    ).toEqual({ kind: 'full', reason: 'unmappable-dependency' });
  });

  it('projects only the active feature waiver requirement with its rationale', async () => {
    const root = await fixture();
    const prdPath = '.docs/specs/audit-fixture.md';
    await mkdir(join(root, '.docs', 'coherence-waivers'), { recursive: true });
    await writeFile(
      join(root, prdPath),
      '# PRD\n\n## Functional Requirements\n- FR-1: The retained requirement.\n- FR-17: The documentation-only requirement.\n',
    );
    await writeFile(
      join(root, '.docs', 'coherence-waivers', 'audit-fixture.md'),
      'Waives: FR-17\n\nRationale: FR-17 is documentation.\n',
    );

    const result = await buildPrdAuditProjection(root);

    if (!result.ok || !('sources' in result.projection.prd)) throw new Error('projection unexpectedly failed');
    expect(result.projection.version).toBe(PRD_AUDIT_PROJECTION_VERSION);
    expect(result.projection.prd.waivedRequirements).toEqual([
      { path: prdPath, requirementId: 'FR-17', rationale: 'FR-17 is documentation.' },
    ]);
    expect(result.projection.prd.waivedRequirements).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ requirementId: 'FR-1' })]),
    );
  });

  it('projects declared FR waiver ids while ignoring non-FR coherence ids', async () => {
    const root = await fixture();
    const prdPath = '.docs/specs/audit-fixture.md';
    await mkdir(join(root, '.docs', 'coherence-waivers'), { recursive: true });
    await writeFile(
      join(root, prdPath),
      '# PRD\n\n## Functional Requirements\n- FR-1: The retained requirement.\n- FR-17: The documentation-only requirement.\n',
    );
    await writeFile(
      join(root, '.docs', 'coherence-waivers', 'audit-fixture.md'),
      'Waives: outcome-3, FR-17\n\nRationale: FR-17 is documentation.\n',
    );

    const result = await buildPrdAuditProjection(root);

    if (!result.ok || !('sources' in result.projection.prd)) throw new Error('projection unexpectedly failed');
    expect(result.projection.prd.waivedRequirements).toEqual([
      { path: prdPath, requirementId: 'FR-17', rationale: 'FR-17 is documentation.' },
    ]);
    expect(result.projection.prd.waivedRequirements).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ requirementId: 'outcome-3' })]),
    );
  });

  it('represents a present PRD without an active waiver as having no waived requirements', async () => {
    const result = await buildPrdAuditProjection(await fixture());

    if (!result.ok || !('sources' in result.projection.prd)) throw new Error('projection unexpectedly failed');
    expect(result.projection.prd.waivedRequirements).toEqual([]);
  });

  it('ignores a waiver whose stem does not belong to the active plan', async () => {
    const root = await fixture();
    await mkdir(join(root, '.docs', 'coherence-waivers'), { recursive: true });
    await writeFile(
      join(root, '.docs', 'specs', 'audit-fixture.md'),
      '# PRD\n\n## Functional Requirements\n- FR-17: The retained requirement.\n',
    );
    await writeFile(
      join(root, '.docs', 'coherence-waivers', 'other-feature.md'),
      'Waives: FR-17\n\nRationale: This is foreign.\n',
    );

    const result = await buildPrdAuditProjection(root);

    if (!result.ok || !('sources' in result.projection.prd)) throw new Error('projection unexpectedly failed');
    expect(result.projection.prd.waivedRequirements).toEqual([]);
  });

  it.each([
    ['an empty rationale', 'Waives: FR-17\n\nRationale:'],
    ['a missing Rationale line', 'Waives: FR-17'],
    ['a missing Waives line', 'Rationale: FR-17 is documentation.'],
  ])('does not discharge a malformed active coherence waiver with %s', async (_name, waiver) => {
    const root = await fixture();
    await mkdir(join(root, '.docs', 'coherence-waivers'), { recursive: true });
    await writeFile(
      join(root, '.docs', 'specs', 'audit-fixture.md'),
      '# PRD\n\n## Functional Requirements\n- FR-17: The retained requirement.\n',
    );
    await writeFile(join(root, '.docs', 'coherence-waivers', 'audit-fixture.md'), waiver);

    const result = await buildPrdAuditProjection(root);

    if (!result.ok || !('sources' in result.projection.prd)) throw new Error('projection unexpectedly failed');
    expect(result.projection.prd.waivedRequirements).toEqual([]);
  });

  it('does not invent an undeclared requirement from an active coherence waiver', async () => {
    const root = await fixture();
    await mkdir(join(root, '.docs', 'coherence-waivers'), { recursive: true });
    await writeFile(
      join(root, '.docs', 'specs', 'audit-fixture.md'),
      '# PRD\n\n## Functional Requirements\n- FR-17: The retained requirement.\n',
    );
    await writeFile(
      join(root, '.docs', 'coherence-waivers', 'audit-fixture.md'),
      'Waives: FR-99\n\nRationale: This requirement is absent.\n',
    );

    const result = await buildPrdAuditProjection(root);

    if (!result.ok || !('sources' in result.projection.prd)) throw new Error('projection unexpectedly failed');
    expect(result.projection.prd.waivedRequirements).toEqual([]);
    expect(result.projection.prd.sources.flatMap((source) => source.requirements)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'FR-99' })]),
    );
  });

  it('does not discharge an FR declared by multiple projected PRD sources', async () => {
    const root = await fixture();
    await mkdir(join(root, '.docs', 'coherence-waivers'), { recursive: true });
    await writeFile(
      join(root, '.docs', 'specs', 'audit-fixture.md'),
      '# PRD\n\n## Functional Requirements\n- FR-17: The primary requirement.\n',
    );
    await writeFile(
      join(root, '.docs', 'specs', '2026-09-30-audit-fixture.md'),
      '# Supplemental PRD\n\n## Functional Requirements\n- FR-17: The supplemental requirement.\n',
    );
    await writeFile(
      join(root, '.docs', 'coherence-waivers', 'audit-fixture.md'),
      'Waives: FR-17\n\nRationale: This requirement is ambiguous.\n',
    );

    const result = await buildPrdAuditProjection(root);

    if (!result.ok || !('sources' in result.projection.prd)) throw new Error('projection unexpectedly failed');
    expect(result.projection.prd.waivedRequirements).toEqual([]);
    expect(result.projection.prd.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ requirements: expect.arrayContaining([expect.objectContaining({ id: 'FR-17' })]) }),
      ]),
    );
    expect(
      result.projection.prd.sources.filter((source) =>
        source.requirements.some((requirement) => requirement.id === 'FR-17'),
      ),
    ).toHaveLength(2);
  });

  it('faults when the active coherence waiver cannot be read as a file', async () => {
    const root = await fixture();
    await mkdir(join(root, '.docs', 'coherence-waivers', 'audit-fixture.md'), { recursive: true });

    await expect(buildPrdAuditProjection(root)).resolves.toMatchObject({
      ok: false,
      fault: {
        dimension: 'coherence-waiver',
        detail: 'active coherence waiver is unreadable',
      },
    });
  });

  it('uses the plan title as plan intent when the plan has no Technical Approach section', async () => {
    const root = await fixture();
    const planPath = join(root, '.docs', 'plans', 'audit-fixture.md');
    const plan = await readFile(planPath, 'utf-8');
    const section = '## Technical Approach\n\nAudit the feature requirements against the delivered source.\n\n';
    expect(plan).toContain(section);
    await writeFile(planPath, plan.replace(section, ''));

    await expect(buildPrdAuditProjection(root)).resolves.toMatchObject({
      ok: true,
      projection: { plan: { intent: 'Implementation Plan: Audit fixture' } },
    });
  });

  it('still faults before dispatch when the plan has neither a Technical Approach section nor a title', async () => {
    const root = await fixture();
    const planPath = join(root, '.docs', 'plans', 'audit-fixture.md');
    const plan = await readFile(planPath, 'utf-8');
    const untitled = plan
      .replace('# Implementation Plan: Audit fixture\n\n', '')
      .replace('## Technical Approach\n\nAudit the feature requirements against the delivered source.\n\n', '');
    expect(untitled).not.toMatch(/^# |Technical Approach/m);
    await writeFile(planPath, untitled);

    await expect(buildPrdAuditProjection(root)).resolves.toEqual({
      ok: false,
      fault: { dimension: 'plan', detail: 'active plan has incomplete audit context' },
    });
  });

  it('rejects each malformed story criterion and task completion block before dispatch', async () => {
    const root = await fixture();
    const stories = join(root, '.docs', 'stories', 'audit-fixture.md');
    await writeFile(
      stories,
      `# Stories\n\n## Story alpha.1: Broken obligation\n\n### Happy Path\n- Given a request, when it is handled, it is visible.\n`,
    );
    await expect(buildPrdAuditProjection(root)).resolves.toMatchObject({
      ok: false,
      fault: {
        source: '.docs/stories/audit-fixture.md',
        dimension: 'malformed-criteria',
        detail: expect.stringContaining('lacks Then'),
      },
    });

    await writeFile(
      stories,
      `# Stories\n\n## Story alpha.1: Valid obligation\n\n### Happy Path\n- Given a request, when it is handled, then it is visible.\n\n### Negative Paths\n- Given a request, when it fails, then it is visible.\n`,
    );
    await writeFile(
      join(root, '.docs', 'plans', 'audit-fixture.md'),
      `# Implementation Plan: Audit fixture\n\n**Stories:** .docs/stories/audit-fixture.md\n\n## Technical Approach\n\nAudit the feature requirements against the delivered source.\n\n### Task task-a: Broken completion\n\n**Story:** Story alpha.1\n**Done when:**\n`,
    );
    await expect(buildPrdAuditProjection(root)).resolves.toMatchObject({
      ok: false,
      fault: { dimension: 'plan task completion conditions', detail: expect.stringContaining('task-a') },
    });
  });
  it.each([
    [
      'a source without a story id',
      '# Stories\n\n### Happy Path\n- Given a request, when it is handled, then it is visible.\n\n### Negative Paths\n- Given a request, when it fails, then it is visible.',
      'missing Story id',
    ],
    [
      'a source without a Happy Path section',
      '# Stories\n\n## Story alpha.1: Broken obligation\n\n### Negative Paths\n- Given a request, when it fails, then it is visible.',
      'missing Happy Path section',
    ],
    [
      'a source without a Negative Paths section',
      '# Stories\n\n## Story alpha.1: Broken obligation\n\n### Happy Path\n- Given a request, when it is handled, then it is visible.',
      'missing Negative Paths section',
    ],
    [
      'a criterion without When',
      '# Stories\n\n## Story alpha.1: Broken obligation\n\n### Happy Path\n- Given a request, then it is visible.\n\n### Negative Paths\n- Given a request, when it fails, then it is visible.',
      'lacks When',
    ],
  ])('rejects %s through the sealed story readability contract', async (_name, storiesText, diagnostic) => {
    const root = await fixture();
    await writeFile(join(root, '.docs', 'stories', 'audit-fixture.md'), storiesText);
    await expect(buildPrdAuditProjection(root)).resolves.toMatchObject({
      ok: false,
      fault: {
        source: '.docs/stories/audit-fixture.md',
        dimension: 'malformed-criteria',
        detail: expect.stringContaining(diagnostic),
      },
    });
  });

  it('projects an exact story requirement association when applicable PRD sources share its id', async () => {
    const root = await fixture();
    await writeFile(
      join(root, '.docs', 'stories', 'audit-fixture.md'),
      `# Stories

## Story alpha.1: Preserve obligations

**Requirements:** .docs/specs/audit-fixture.md:FR-1

### Happy Path
- Given the feature is audited, when its source meets the documented behavior, then the audit can pass.

### Negative Paths
- Given the feature omits the documented behavior, when its source is audited, then the audit reports the gap.

## Story beta.2: Preserve negative obligations

### Happy Path
- Given the audit receives documented evidence, when the negative obligation is satisfied, then the audit retains its attribution.

### Negative Paths
- Given the negative obligation is omitted, when the audit evaluates the feature, then the audit reports the attributable gap.
`,
    );
    await writeFile(
      join(root, '.docs', 'specs', 'audit-fixture.md'),
      '# PRD\n\n## Functional Requirements\n- FR-1: The primary source obligation.\n',
    );
    await writeFile(
      join(root, '.docs', 'specs', '2026-09-30-audit-fixture.md'),
      '# Supplemental PRD\n\n## Functional Requirements\n- FR-1: The supplemental source obligation.\n',
    );

    const result = await buildPrdAuditProjection(root);

    if (!result.ok) throw new Error(`projection failed: ${result.fault.dimension}`);
    expect(result.projection.criteria).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'Salpha.1.1',
          requirementAssociations: [{ path: '.docs/specs/audit-fixture.md', requirementId: 'FR-1' }],
        }),
        expect.objectContaining({
          id: 'Salpha.1.2',
          requirementAssociations: [{ path: '.docs/specs/audit-fixture.md', requirementId: 'FR-1' }],
        }),
      ]),
    );
  });

  it('independently resolves populated feature obligations, scoped changes, and attributable history', async () => {
    const result = await buildPrdAuditProjection(await fixture());

    if (!result.ok) throw new Error(`projection failed: ${result.fault.dimension}`);
    expect(result.projection.criteria).toEqual([
      {
        id: 'Salpha.1.1',
        storyId: 'alpha.1',
        kind: 'happy',
        text: 'Given the feature is audited, when its source meets the documented behavior, then the audit can pass.',
        requirementAssociations: [],
      },
      {
        id: 'Salpha.1.2',
        storyId: 'alpha.1',
        kind: 'negative',
        text: 'Given the feature omits the documented behavior, when its source is audited, then the audit reports the gap.',
        requirementAssociations: [],
      },
      {
        id: 'Sbeta.2.1',
        storyId: 'beta.2',
        kind: 'happy',
        text: 'Given the audit receives documented evidence, when the negative obligation is satisfied, then the audit retains its attribution.',
        requirementAssociations: [],
      },
      {
        id: 'Sbeta.2.2',
        storyId: 'beta.2',
        kind: 'negative',
        text: 'Given the negative obligation is omitted, when the audit evaluates the feature, then the audit reports the attributable gap.',
        requirementAssociations: [],
      },
    ]);
    expect(result.projection.tasks).toEqual([
      {
        id: 'task-a',
        storyIds: ['alpha.1'],
        doneWhen: ['The published behavior preserves the documented outcome.'],
      },
      {
        id: 'task-b',
        storyIds: ['beta.2'],
        doneWhen: [
          'The published behavior reports the documented gap.',
          'The report remains attributable to Story beta.2.',
        ],
      },
    ]);

    expect(result).toMatchObject({
      ok: true,
      projection: {
        version: PRD_AUDIT_PROJECTION_VERSION,
        plan: { intent: 'Audit the feature requirements against the delivered source.' },
        criteria: [
          { id: 'Salpha.1.1', storyId: 'alpha.1', kind: 'happy' },
          { id: 'Salpha.1.2', storyId: 'alpha.1', kind: 'negative' },
          { id: 'Sbeta.2.1', storyId: 'beta.2', kind: 'happy' },
          { id: 'Sbeta.2.2', storyId: 'beta.2', kind: 'negative' },
        ],
        tasks: [
          {
            id: 'task-a',
            storyIds: ['alpha.1'],
            doneWhen: ['The published behavior preserves the documented outcome.'],
          },
          {
            id: 'task-b',
            storyIds: ['beta.2'],
            doneWhen: [
              'The published behavior reports the documented gap.',
              'The report remains attributable to Story beta.2.',
            ],
          },
        ],
        prd: {
          sources: [
            {
              path: '.docs/specs/2026-09-30-audit-fixture.md',
              requirements: [{ id: 'FR-8', text: 'The audit retains every applicable PRD source.' }],
            },
            {
              path: '.docs/specs/audit-fixture.md',
              requirements: [
                { id: 'FR-7', text: 'The audit preserves the documented outcome.' },
                { id: 'FR-9', text: 'The audit retains bolded requirement syntax.' },
              ],
            },
          ],
        },
        coherence: [
          { rowClass: 'fr', id: 'FR-7', citedIds: ['story-alpha.1'] },
          { rowClass: 'story', id: 'story-alpha.1', citedIds: ['task-a'] },
        ],
        changes: expect.objectContaining({
          changedFiles: expect.arrayContaining([expect.objectContaining({ path: 'src.ts' })]),
        }),
        history: expect.objectContaining({
          decisions: [
            expect.objectContaining({
              criterion: 'NC.1',
              authority: 'accept',
              operator: 'operator@example.test',
              originalSource: expect.objectContaining({ id: 'prd-audit:NC.1' }),
            }),
          ],
        }),
      },
    });
  });

  it('keeps technical-work obligations while representing absent optional sources explicitly', async () => {
    const root = await fixture();
    await Promise.all([
      rm(join(root, '.docs', 'specs', 'audit-fixture.md')),
      rm(join(root, '.docs', 'specs', '2026-09-30-audit-fixture.md')),
      rm(join(root, '.pipeline', 'accepted-widenings.json')),
      rm(join(root, '.docs', 'coherence', 'audit-fixture.md')),
    ]);

    const result = await buildPrdAuditProjection(root);

    expect(result).toMatchObject({
      ok: true,
      projection: {
        version: PRD_AUDIT_PROJECTION_VERSION,
        criteria: [
          { id: 'Salpha.1.1', kind: 'happy' },
          { id: 'Salpha.1.2', kind: 'negative' },
          { id: 'Sbeta.2.1', kind: 'happy' },
          { id: 'Sbeta.2.2', kind: 'negative' },
        ],
        tasks: [
          {
            id: 'task-a',
            storyIds: ['alpha.1'],
            doneWhen: ['The published behavior preserves the documented outcome.'],
          },
          {
            id: 'task-b',
            storyIds: ['beta.2'],
            doneWhen: [
              'The published behavior reports the documented gap.',
              'The report remains attributable to Story beta.2.',
            ],
          },
        ],
        prd: { kind: 'absent' },
        coherence: { kind: 'absent' },
        history: { kind: 'absent' },
      },
    });
  });

  it('bounds changed-file excerpts while retaining complete structured obligations', async () => {
    const root = await fixture();
    const git = async (...args: string[]) => execFileAsync('git', ['-C', root, ...args]);
    const atLimitPath = join(root, 'b-at-limit.ts');
    await writeFile(atLimitPath, 'x');
    await git('add', 'b-at-limit.ts');
    const provisional = (await git('diff', '--cached', '--', 'b-at-limit.ts')).stdout;
    const diffOverhead = Buffer.byteLength(provisional, 'utf-8') - 1;
    let atLimitContent = 'x'.repeat(256 * 1024 - diffOverhead);
    await writeFile(atLimitPath, atLimitContent);
    await git('add', 'b-at-limit.ts');
    const actualBytes = Buffer.byteLength((await git('diff', '--cached', '--', 'b-at-limit.ts')).stdout, 'utf-8');
    if (actualBytes !== 256 * 1024) {
      atLimitContent = atLimitContent.slice(0, atLimitContent.length - (actualBytes - 256 * 1024));
      await writeFile(atLimitPath, atLimitContent);
      await git('add', 'b-at-limit.ts');
    }
    await git('add', 'b-at-limit.ts');
    await git('commit', '-m', 'at limit diff fixture');
    const atLimit = await buildPrdAuditProjection(root);

    await Promise.all([
      writeFile(join(root, 'a-per-file.ts'), 'x'.repeat(256 * 1024)),
      writeFile(join(root, 'c-total-one.ts'), 'x'.repeat(128 * 1024)),
      writeFile(join(root, 'c-total-two.ts'), 'x'.repeat(128 * 1024)),
      writeFile(join(root, 'c-total-three.ts'), 'x'.repeat(128 * 1024)),
      writeFile(join(root, 'é-per-file.ts'), 'x'.repeat(256 * 1024)),
    ]);
    await git('add', '.');
    await git('commit', '-m', 'bounded diff fixture');

    const overflow = await buildPrdAuditProjection(root);

    expect({ atLimit, overflow }).toMatchObject({
      atLimit: {
        ok: true,
        projection: { changes: { excerpts: expect.arrayContaining([expect.stringContaining('b-at-limit.ts')]) } },
      },
      overflow: {
        ok: true,
        projection: {
          criteria: [
            {
              id: 'Salpha.1.1',
              text: 'Given the feature is audited, when its source meets the documented behavior, then the audit can pass.',
            },
            {
              id: 'Salpha.1.2',
              text: 'Given the feature omits the documented behavior, when its source is audited, then the audit reports the gap.',
            },
            {
              id: 'Sbeta.2.1',
              text: 'Given the audit receives documented evidence, when the negative obligation is satisfied, then the audit retains its attribution.',
            },
            {
              id: 'Sbeta.2.2',
              text: 'Given the negative obligation is omitted, when the audit evaluates the feature, then the audit reports the attributable gap.',
            },
          ],
          tasks: [
            {
              id: 'task-a',
              doneWhen: ['The published behavior preserves the documented outcome.'],
            },
            {
              id: 'task-b',
              doneWhen: [
                'The published behavior reports the documented gap.',
                'The report remains attributable to Story beta.2.',
              ],
            },
          ],
          prd: {
            sources: expect.arrayContaining([
              expect.objectContaining({
                path: '.docs/specs/audit-fixture.md',
                requirements: expect.arrayContaining([
                  { id: 'FR-7', text: 'The audit preserves the documented outcome.' },
                  { id: 'FR-9', text: 'The audit retains bolded requirement syntax.' },
                ]),
                intent: {
                  goals: { kind: 'present', text: '- Preserve the documented outcome.' },
                  nonGoals: { kind: 'present', text: '- Do not broaden unrelated behavior.' },
                  inScope: { kind: 'present', text: '- Bounded evidence for the active audit.' },
                  outOfScope: { kind: 'present', text: '- Replacing the reviewer contract.' },
                },
              }),
              expect.objectContaining({
                path: '.docs/specs/2026-09-30-audit-fixture.md',
                intent: {
                  goals: { kind: 'absent' },
                  nonGoals: { kind: 'absent' },
                  inScope: { kind: 'absent' },
                  outOfScope: { kind: 'absent' },
                },
              }),
            ]),
          },
          changes: {
            omittedFiles: expect.arrayContaining([
              expect.objectContaining({
                path: 'a-per-file.ts',
                digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                locator: expect.objectContaining({ kind: 'git-diff', path: 'a-per-file.ts' }),
              }),
              expect.objectContaining({
                path: 'c-total-three.ts',
                digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                locator: expect.objectContaining({ kind: 'git-diff', path: 'c-total-three.ts' }),
              }),
              expect.objectContaining({
                path: 'é-per-file.ts',
                digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
                locator: expect.objectContaining({ kind: 'git-diff', path: 'é-per-file.ts' }),
              }),
            ]),
          },
        },
      },
    });
  });

  it('refuses every over-limit structured corpus dimension and the total envelope without a shortened projection', async () => {
    const root = await fixture();
    const cases: readonly { readonly limits: Partial<PrdAuditProjectionLimits>; readonly dimension: string }[] = [
      { limits: { planIntentBytes: 1 }, dimension: 'plan-intent' },
      { limits: { planTasksBytes: 1 }, dimension: 'plan-tasks' },
      { limits: { criteriaBytes: 1 }, dimension: 'criteria' },
      { limits: { prdIntentBytes: 1 }, dimension: 'prd-intent' },
      { limits: { coherenceBytes: 1 }, dimension: 'coherence' },
      { limits: { historyBytes: 1 }, dimension: 'history' },
      { limits: { totalBytes: 1 }, dimension: 'total' },
    ];

    for (const { limits, dimension } of cases) {
      const result = await buildPrdAuditProjection(root, undefined, limits);

      expect(result).toMatchObject({
        ok: false,
        fault: { dimension, actual: expect.any(Number), limit: 1 },
      });
      if (result.ok) throw new Error('expected an over-limit projection fault');
      const fault = result.fault as { readonly actual: number; readonly limit: number };
      expect(fault.actual).toBeGreaterThan(fault.limit);
      expect(result).not.toHaveProperty('projection');
    }
  });

  it('rejects a valid foreign widening history without rewriting its recovery source', async () => {
    const root = await fixture();
    const historyPath = join(root, '.pipeline', 'accepted-widenings.json');
    const foreignHistory = JSON.stringify({
      version: 2,
      feature: { version: 1, repository: 'fixture-repository', feature: 'foreign-fixture' },
      decisions: [],
    });
    await writeFile(historyPath, foreignHistory);

    const result = await buildPrdAuditProjection(root);

    expect({ result, bytes: await readFile(historyPath, 'utf-8') }).toEqual({
      result: {
        ok: false,
        fault: {
          dimension: 'history',
          source: 'widening',
          detail: 'widening history at .pipeline/accepted-widenings.json is foreign to the active feature',
        },
      },
      bytes: foreignHistory,
    });
  });

  it('keeps case-only widening history and rejects a foreign case-store feature without rewriting it', async () => {
    const root = await fixture();
    await rm(join(root, '.pipeline', 'accepted-widenings.json'));
    const casePath = join(root, '.pipeline', 'remediation-cases.json');
    const caseHistory = {
      version: 'v2',
      feature: { version: 'v1', repository: 'fixture-repository', feature: 'audit-fixture' },
      cases: [],
      suppressions: [],
      prdWideningCases: [
        {
          id: 'prd-case-1',
          domain: 'prd_widening',
          originalSources: [{ sourceId: 'NC-1', snapshot: 'Original widening.' }],
          currentSources: [{ sourceId: 'NC-1', snapshot: 'Current widening.', recordedAt: '2026-09-09T12:00:00.000Z' }],
          relationships: [
            { currentSourceId: 'NC-1', kind: 'same-case', caseId: 'prd-case-1', reason: 'Same behavior.' },
          ],
        },
      ],
    };
    await writeFile(casePath, JSON.stringify(caseHistory));
    await expect(buildPrdAuditProjection(root)).resolves.toMatchObject({
      ok: true,
      projection: { history: { decisions: [], cases: [expect.objectContaining({ id: 'prd-case-1' })] } },
    });

    const foreignCaseHistory = JSON.stringify({
      ...caseHistory,
      feature: { ...caseHistory.feature, feature: 'foreign-fixture' },
    });
    await writeFile(casePath, foreignCaseHistory);

    expect({
      result: await buildPrdAuditProjection(root),
      bytes: await readFile(casePath, 'utf-8'),
    }).toEqual({
      result: {
        ok: false,
        fault: {
          dimension: 'history',
          source: 'widening',
          detail: 'widening case history at .pipeline/remediation-cases.json is foreign to the active feature',
        },
      },
      bytes: foreignCaseHistory,
    });
  });

  it('rejects corrupt and unsupported case-only history without rewriting its recovery source', async () => {
    const root = await fixture();
    await rm(join(root, '.pipeline', 'accepted-widenings.json'));
    const casePath = join(root, '.pipeline', 'remediation-cases.json');
    const histories = [
      {
        bytes: '{not json',
        detail: 'widening case history at .pipeline/remediation-cases.json is corrupt',
      },
      {
        bytes: JSON.stringify({ version: 'v4' }),
        detail: 'widening case history at .pipeline/remediation-cases.json is corrupt',
      },
    ] as const;

    for (const history of histories) {
      await writeFile(casePath, history.bytes);
      expect({
        result: await buildPrdAuditProjection(root),
        bytes: await readFile(casePath, 'utf-8'),
      }).toEqual({
        result: {
          ok: false,
          fault: { dimension: 'history', source: 'widening', detail: history.detail },
        },
        bytes: history.bytes,
      });
    }
  });

  it('rejects corrupt, foreign, and unsupported present widening history without rewriting its recovery source', async () => {
    const root = await fixture();
    const historyPath = join(root, '.pipeline', 'accepted-widenings.json');
    const histories = [
      {
        bytes: '{not json',
        detail: 'widening history at .pipeline/accepted-widenings.json is corrupt',
      },
      {
        bytes: JSON.stringify({
          version: 2,
          feature: { version: 1, repository: 'fixture-repository', feature: 'foreign-fixture' },
          decisions: [],
        }),
        detail: 'widening history at .pipeline/accepted-widenings.json is foreign to the active feature',
      },
      {
        bytes: JSON.stringify({
          version: 3,
          feature: { version: 1, repository: 'fixture-repository', feature: 'audit-fixture' },
          decisions: [],
        }),
        detail: 'widening history at .pipeline/accepted-widenings.json has an unsupported version',
      },
    ] as const;

    for (const history of histories) {
      await writeFile(historyPath, history.bytes);
      const result = await buildPrdAuditProjection(root);

      expect({ result, bytes: await readFile(historyPath, 'utf-8') }).toEqual({
        result: {
          ok: false,
          fault: { dimension: 'history', source: 'widening', detail: history.detail },
        },
        bytes: history.bytes,
      });
    }
  });

  it('rejects a missing coherence-required PRD without substituting a foreign source', async () => {
    const root = await fixture();
    const foreignPrdPath = join(root, '.docs', 'specs', 'foreign-fixture.md');
    const foreignPrd = '# PRD\n\n## Functional Requirements\n- FR-1: Foreign requirement.\n';
    await Promise.all([
      rm(join(root, '.docs', 'specs', 'audit-fixture.md')),
      rm(join(root, '.docs', 'specs', '2026-09-30-audit-fixture.md')),
      writeFile(foreignPrdPath, foreignPrd),
    ]);

    const result = await buildPrdAuditProjection(root);

    expect({ result, bytes: await readFile(foreignPrdPath, 'utf-8') }).toEqual({
      result: {
        ok: false,
        fault: { dimension: 'prd', detail: 'active PRD required by coherence is unavailable' },
      },
      bytes: foreignPrd,
    });
  });

  it('rejects a missing active plan without substituting a valid foreign plan', async () => {
    const root = await fixture();
    const activePlanPath = join(root, '.docs', 'plans', 'audit-fixture.md');
    const foreignPlanPath = join(root, '.docs', 'plans', 'foreign-fixture.md');
    const foreignPlan = '# Implementation Plan: Foreign fixture\n\n## Technical Approach\n\nForeign intent.\n';
    await Promise.all([rm(activePlanPath), writeFile(foreignPlanPath, foreignPlan)]);

    const result = await buildPrdAuditProjection(root);

    expect({ result, bytes: await readFile(foreignPlanPath, 'utf-8') }).toEqual({
      result: {
        ok: false,
        fault: { dimension: 'plan', detail: 'active plan is unreadable' },
      },
      bytes: foreignPlan,
    });
  });

  it('rejects missing sealed stories without substituting a valid foreign story source', async () => {
    const root = await fixture();
    const activeStoriesPath = join(root, '.docs', 'stories', 'audit-fixture.md');
    const foreignStoriesPath = join(root, '.docs', 'stories', 'foreign-fixture.md');
    const foreignStories =
      '# Stories\n\n## Story foreign.1: Foreign obligation\n\n### Happy Path\n- Given foreign input, when reviewed, then it passes.\n';
    await Promise.all([rm(activeStoriesPath), writeFile(foreignStoriesPath, foreignStories)]);

    const result = await buildPrdAuditProjection(root);

    expect({ result, bytes: await readFile(foreignStoriesPath, 'utf-8') }).toEqual({
      result: {
        ok: false,
        fault: {
          source: '.docs/stories/audit-fixture.md',
          dimension: 'stories',
          detail: 'sealed stories are unreadable',
        },
      },
      bytes: foreignStories,
    });
  });
  it('carries explicit unverified Done-when closes and an empty list for legacy or absent task status', async () => {
    const root = await fixture();
    const statusPath = join(root, '.pipeline', 'task-status.json');

    const absent = await buildPrdAuditProjection(root);
    expect(absent.ok && absent.projection.unverifiedDoneWhen).toEqual([]);

    await writeFile(statusPath, JSON.stringify({ tasks: [{ id: '4', status: 'completed' }] }));
    const legacy = await buildPrdAuditProjection(root);
    expect(legacy.ok && legacy.projection.unverifiedDoneWhen).toEqual([]);

    await writeFile(
      statusPath,
      JSON.stringify({
        tasks: [
          {
            id: '4',
            status: 'completed',
            doneWhen: [
              {
                check: '[test] the service-backed outcome holds',
                evidence: 'service unavailable',
                source: 'unverified',
                reason: 'service unavailable',
              },
              { check: 'a reported outcome', evidence: 'reported', source: 'reported' },
            ],
          },
        ],
      }),
    );
    const unverified = await buildPrdAuditProjection(root);
    expect(unverified.ok && unverified.projection.unverifiedDoneWhen).toEqual([
      { taskId: '4', check: '[test] the service-backed outcome holds', reason: 'service unavailable' },
    ]);
  });
});
