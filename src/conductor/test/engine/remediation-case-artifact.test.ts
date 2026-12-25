// Covers: task:1, task:3, task:4
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readRemediationCaseJudgement,
  relocateRemediationCaseJudgement,
} from '../../src/engine/remediation-case-artifact.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { validateRemediationCaseGraph } from '../../src/engine/remediation-case-validator.js';

const CASE_V1 = {
  mode: 'case-v1',
  domain: 'build_review',
  sourceOutcomes: [
    { sourceId: 'testQuality:finding-1', outcome: 'acted', caseRef: 'case-a' },
    { sourceId: 'testQuality:finding-2', outcome: 'deferred', caseRef: 'case-b' },
    { sourceId: 'testQuality:finding-3', outcome: 'rejected', caseRef: 'case-c' },
    { sourceId: 'testQuality:finding-4', outcome: 'merged', caseRef: 'case-a' },
  ],
  cases: [
    {
      caseRef: 'case-a',
      existingCaseId: 'remcase-existing-a',
      disposition: 'act',
      priority: 'high',
      rationale: 'The current test never observes the changed production branch.',
      confidence: 'high',
      effect: {
        kind: 'action',
        route: 'build',
        tasks: [{ title: 'src/widget.ts:20 — cover the changed branch.' }],
      },
    },
    {
      caseRef: 'case-b',
      disposition: 'defer',
      priority: 'low',
      rationale: 'The issue belongs to a follow-up that is outside the active plan.',
      confidence: 'medium',
      effect: {
        kind: 'deferral',
        title: 'Cover the follow-up widget branch',
        body: 'The behavior is outside the active plan.',
        exclusionRationale: 'No current plan task admits this follow-up behavior.',
      },
    },
    {
      caseRef: 'case-c',
      disposition: 'reject',
      priority: 'medium',
      rationale: 'The finding does not violate the governing rubric contract.',
      confidence: 'low',
      effect: { kind: 'none' },
    },
  ],
} as const;

const REFUTE_CASE = {
  caseRef: 'case-refuted',
  existingCaseId: 'remcase-existing-refuted',
  disposition: 'refute',
  priority: 'high',
  rationale: 'The finding is contradicted by the existing coverage.',
  confidence: 'high',
  effect: { kind: 'none' },
  refutation: {
    claim: 'The changed branch has no behavioral coverage.',
    assertions: [
      {
        assertion: 'The existing test invokes the changed branch.',
        verdict: 'refuted',
        evidence: [{ path: 'src/widget.test.ts', excerpt: 'it covers the changed branch' }],
      },
    ],
  },
} as const;

const REFUTE_CASE_V1 = {
  mode: 'case-v1',
  domain: 'build_review',
  sourceOutcomes: [{ sourceId: 'testQuality:finding-refuted', outcome: 'refuted', caseRef: 'case-refuted' }],
  cases: [REFUTE_CASE],
} as const;

const CASE_V2 = {
  mode: 'case-v2',
  domain: 'build_review',
  sourceOutcomes: [
    { sourceId: 'customA:finding-1', outcome: 'acted', caseRef: 'case-repair' },
    { sourceId: 'customB:finding-2', outcome: 'merged', caseRef: 'case-repair' },
  ],
  cases: [
    {
      caseRef: 'case-repair',
      existingCaseId: 'remcase-existing-repair',
      disposition: 'act',
      priority: 'high',
      rationale: 'Both policies identify the same missing behavior.',
      confidence: 'high',
      effect: {
        kind: 'action',
        route: 'build',
        tasks: [
          {
            title: 'src/widget.ts:20 — cover the changed branch.',
            admittedTaskIds: ['29'],
            admissionRationale: 'Task 29 owns the case-v2 artifact contract.',
          },
        ],
      },
    },
  ],
  consistency: {
    verdict: 'consistent',
    sourceIds: ['customA:finding-1', 'customB:finding-2'],
    caseRefs: ['case-repair'],
    rationale: 'One repair satisfies both findings without changing approved scope.',
  },
} as const;

describe('remediation case artifact', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'remediation-case-artifact-'));
    await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  async function read(value: unknown) {
    await writeFile(join(projectRoot, '.pipeline/remediation.json'), JSON.stringify(value), 'utf8');
    return readRemediationCaseJudgement(projectRoot, Date.now() - 60_000);
  }

  it('returns every case-v1 source and case field without provider durable ids', async () => {
    const result = await read(CASE_V1);

    expect(result).toEqual({ ok: true, judgement: CASE_V1 });
  });

  // Covers: task:5
  it('moves a parsed feature judgement into child 4 and removes the feature-level artifact', async () => {
    await writeFile(join(projectRoot, '.pipeline/remediation.json'), JSON.stringify(CASE_V1), 'utf8');

    await expect(readRemediationCaseJudgement(projectRoot, Date.now() - 60_000)).resolves.toEqual({
      ok: true,
      judgement: CASE_V1,
    });
    await relocateRemediationCaseJudgement(projectRoot, parseChildId(4)!);

    await expect(readFile(join(projectRoot, '.pipeline/children/4/remediation.json'), 'utf8')).resolves.toBe(
      JSON.stringify(CASE_V1),
    );
    await expect(readFile(join(projectRoot, '.pipeline/remediation.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  // Covers: task:5
  it('leaves every child region unchanged when the feature judgement cannot parse', async () => {
    const childRegion = join(projectRoot, '.pipeline/children/3');
    await mkdir(childRegion, { recursive: true });
    await writeFile(join(childRegion, 'existing.json'), '{"kept":true}', 'utf8');
    await writeFile(join(projectRoot, '.pipeline/remediation.json'), '{not-json', 'utf8');
    const before = await readdir(join(projectRoot, '.pipeline/children'), { recursive: true });

    await expect(readRemediationCaseJudgement(projectRoot, Date.now() - 60_000)).resolves.toEqual({
      ok: false,
      reason: 'invalid-json',
    });

    await expect(readdir(join(projectRoot, '.pipeline/children'), { recursive: true })).resolves.toEqual(before);
  });

  // Covers: task:5
  it('keeps a parsed judgement at the feature-level path when no child is active', async () => {
    await writeFile(join(projectRoot, '.pipeline/remediation.json'), JSON.stringify(CASE_V1), 'utf8');

    await expect(readRemediationCaseJudgement(projectRoot, Date.now() - 60_000)).resolves.toEqual({
      ok: true,
      judgement: CASE_V1,
    });
    await expect(readFile(join(projectRoot, '.pipeline/remediation.json'), 'utf8')).resolves.toBe(
      JSON.stringify(CASE_V1),
    );
    await expect(readFile(join(projectRoot, '.pipeline/children/4/remediation.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('admits an act row declaring a distinct resolved case and preserves it in the graph', async () => {
    const distinctFrom = [{ caseId: 'R', reason: 'asserts daemon-liveness staleness' }] as const;
    const judgement = {
      ...CASE_V1,
      cases: [
        {
          ...CASE_V1.cases[0],
          distinctFrom,
        },
        ...CASE_V1.cases.slice(1),
      ],
    };

    const parsed = await read(judgement);
    expect(
      parsed.ok &&
        validateRemediationCaseGraph(
          CASE_V1.sourceOutcomes.map((source) => source.sourceId),
          parsed.judgement,
        ),
    ).toEqual(
      expect.objectContaining({
        ok: true,
        graph: expect.objectContaining({
          cases: expect.arrayContaining([
            expect.objectContaining({
              case: expect.objectContaining({ distinctFrom }),
            }),
          ]),
        }),
      }),
    );
  });

  it('accepts a bound act row declaring a residual-gap reRaise', async () => {
    const reRaise = { kind: 'residual-gap', reason: 'the repair left a narrower gap' } as const;
    const judgement = {
      ...CASE_V1,
      cases: [{ ...CASE_V1.cases[0], reRaise }, ...CASE_V1.cases.slice(1)],
    };

    await expect(read(judgement)).resolves.toEqual({
      ok: true,
      judgement,
    });
  });

  it('accepts a bound act row declaring a repeat reRaise', async () => {
    const reRaise = { kind: 'repeat', reason: 'the same defect is back' } as const;
    const judgement = {
      ...CASE_V1,
      cases: [{ ...CASE_V1.cases[0], reRaise }, ...CASE_V1.cases.slice(1)],
    };

    await expect(read(judgement)).resolves.toEqual({
      ok: true,
      judgement,
    });
  });

  async function expectMalformedReRaise(reRaise: unknown) {
    const judgement = {
      ...CASE_V1,
      cases: [{ ...CASE_V1.cases[0], reRaise }, ...CASE_V1.cases.slice(1)],
    };

    await expect(read(judgement)).resolves.toEqual({ ok: false, reason: 'invalid-case-keys' });
  }

  it('rejects reRaise with an unknown kind as a malformed case row', async () => {
    await expectMalformedReRaise({ kind: 'maybe', reason: 'the repair left a narrower gap' });
  });

  it('rejects reRaise with an empty reason as a malformed case row', async () => {
    await expectMalformedReRaise({ kind: 'residual-gap', reason: '' });
  });

  it('rejects reRaise with an 8,001 character reason as a malformed case row', async () => {
    await expectMalformedReRaise({ kind: 'residual-gap', reason: 'r'.repeat(8_001) });
  });

  it('rejects reRaise with an extra note as a malformed case row', async () => {
    await expectMalformedReRaise({
      kind: 'residual-gap',
      reason: 'the repair left a narrower gap',
      note: 'unexpected',
    });
  });

  it.each([
    ['an empty list', []],
    ['an empty reason', [{ caseId: 'R', reason: '' }]],
    ['an over-bound reason', [{ caseId: 'R', reason: 'r'.repeat(8_001) }]],
    ['an entry with an extra key', [{ caseId: 'R', reason: 'A separate concern.', extra: true }]],
  ])('rejects distinctFrom with %s as a malformed case row', async (_name, distinctFrom) => {
    const judgement = {
      ...CASE_V1,
      cases: [{ ...CASE_V1.cases[0], distinctFrom }, ...CASE_V1.cases.slice(1)],
    };

    await expect(read(judgement)).resolves.toEqual({ ok: false, reason: 'invalid-case-keys' });
  });

  it('round-trips a case-v2 duplicate repair graph with task admission and consistency provenance', async () => {
    const result = await read(CASE_V2);

    expect(result).toEqual({ ok: true, judgement: CASE_V2 });
  });

  // Covers: S3.1, task:1
  it('retains explicit prerequisite evidence for independent actions in both case modes', async () => {
    const requiresCases = [] as const;
    const requiresCasesRationale = 'This repair is independent of every other proposed case.';
    const caseV1 = {
      ...CASE_V1,
      cases: [
        {
          ...CASE_V1.cases[0],
          effect: {
            ...CASE_V1.cases[0].effect,
            tasks: [{ ...CASE_V1.cases[0].effect.tasks[0], requiresCases, requiresCasesRationale }],
          },
        },
        ...CASE_V1.cases.slice(1),
      ],
    };
    const caseV2 = {
      ...CASE_V2,
      cases: [
        {
          ...CASE_V2.cases[0],
          effect: {
            ...CASE_V2.cases[0].effect,
            tasks: [{ ...CASE_V2.cases[0].effect.tasks[0], requiresCases, requiresCasesRationale }],
          },
        },
      ],
    };

    for (const judgement of [caseV1, caseV2]) {
      const parsed = await read(judgement);
      expect(parsed).toEqual({ ok: true, judgement });
      if (!parsed.ok) continue;
      const graph = validateRemediationCaseGraph(
        judgement.sourceOutcomes.map((source) => source.sourceId),
        parsed.judgement,
        judgement.mode === 'case-v2'
          ? { existingCaseIds: ['remcase-existing-repair'], admittedTaskIds: ['29'] }
          : {},
      );
      expect(graph).toEqual(
        expect.objectContaining({
          ok: true,
          graph: expect.objectContaining({
            cases: expect.arrayContaining([
              expect.objectContaining({
                case: expect.objectContaining({
                  effect: expect.objectContaining({
                    tasks: expect.arrayContaining([expect.objectContaining({ requiresCases, requiresCasesRationale })]),
                  }),
                }),
              }),
            ]),
          }),
        }),
      );
    }
  });

  it('retains an explicit unknown prerequisite state without inventing a rationale', async () => {
    const judgement = {
      ...CASE_V1,
      cases: [
        {
          ...CASE_V1.cases[0],
          effect: {
            ...CASE_V1.cases[0].effect,
            tasks: [{ ...CASE_V1.cases[0].effect.tasks[0], requiresCases: 'unknown' }],
          },
        },
        ...CASE_V1.cases.slice(1),
      ],
    };

    await expect(read(judgement)).resolves.toEqual({ ok: true, judgement });
  });

  it.each([
    ['duplicate prerequisite references', ['case-b', 'case-b'], 'because the same case blocks this repair'],
    ['a known prerequisite list without rationale', ['case-b'], undefined],
    ['unknown prerequisites with a fabricated rationale', 'unknown', 'the relation is unknown'],
  ])('rejects %s in an action task', async (_name, requiresCases, requiresCasesRationale) => {
    const actionTask = {
      ...CASE_V1.cases[0].effect.tasks[0],
      requiresCases,
      ...(requiresCasesRationale === undefined ? {} : { requiresCasesRationale }),
    };
    const judgement = {
      ...CASE_V1,
      cases: [
        { ...CASE_V1.cases[0], effect: { ...CASE_V1.cases[0].effect, tasks: [actionTask] } },
        ...CASE_V1.cases.slice(1),
      ],
    };

    await expect(read(judgement)).resolves.toEqual({ ok: false, reason: 'invalid-action-effect' });
  });

  it('refuses a case-v2 action that omits the admitted-plan-task provenance', async () => {
    const judgement = {
      ...CASE_V2,
      cases: [
        {
          ...CASE_V2.cases[0],
          effect: {
            kind: 'action',
            route: 'build',
            tasks: [{ title: 'src/widget.ts:20 — cover the changed branch.' }],
          },
        },
      ],
    };

    await expect(read(judgement)).resolves.toEqual({ ok: false, reason: 'invalid-action-effect' });
  });

  it.each(['product', 'plan', 'architecture'] as const)(
    'round-trips a case-v2 %s escalation without an action effect',
    async (owner) => {
      const judgement = {
        mode: 'case-v2',
        domain: 'build_review',
        sourceOutcomes: [{ sourceId: `custom:${owner}`, outcome: 'escalate', caseRef: 'case-stop' }],
        cases: [
          {
            caseRef: 'case-stop',
            disposition: 'escalate',
            priority: 'high',
            rationale: `The finding requires a ${owner} decision.`,
            confidence: 'high',
            effect: { kind: 'none' },
            escalation: { owner },
          },
        ],
        consistency: {
          verdict: 'blocked',
          sourceIds: [`custom:${owner}`],
          caseRefs: ['case-stop'],
          rationale: `The ${owner} decision is outside the approved implementation scope.`,
        },
      } as const;

      expect(await read(judgement)).toEqual({ ok: true, judgement });
    },
  );

  it('round-trips the inherited refute payload and existing-case binding in case-v2', async () => {
    const judgement = {
      mode: 'case-v2',
      domain: 'build_review',
      sourceOutcomes: [{ sourceId: 'testQuality:finding-refuted', outcome: 'refuted', caseRef: 'case-refuted' }],
      cases: [REFUTE_CASE],
      consistency: {
        verdict: 'consistent',
        sourceIds: ['testQuality:finding-refuted'],
        caseRefs: ['case-refuted'],
        rationale: 'The bound case is terminally refuted by current assertion evidence.',
      },
    } as const;

    expect(await read(judgement)).toEqual({ ok: true, judgement });
  });

  it('parses a refute row and its typed refutation record', async () => {
    const result = await read(REFUTE_CASE_V1);

    expect(result).toEqual({ ok: true, judgement: REFUTE_CASE_V1 });
  });

  it('parses a refute row with a deferral effect', async () => {
    const judgement = {
      ...REFUTE_CASE_V1,
      cases: [{ ...REFUTE_CASE, effect: CASE_V1.cases[1].effect }],
    };
    const result = await read(judgement);

    expect(result).toEqual({ ok: true, judgement });
  });

  it.each(['line', 'lineNumber', 'hunk', 'sha', 'commit'])(
    'rejects refutation evidence carrying %s',
    async (forbiddenKey) => {
      const result = await read({
        ...REFUTE_CASE_V1,
        cases: [
          {
            ...REFUTE_CASE,
            refutation: {
              ...REFUTE_CASE.refutation,
              assertions: [
                {
                  ...REFUTE_CASE.refutation.assertions[0],
                  evidence: [{ ...REFUTE_CASE.refutation.assertions[0].evidence[0], [forbiddenKey]: 1 }],
                },
              ],
            },
          },
        ],
      });

      expect(result).toEqual({ ok: false, reason: 'malformed-refutation-evidence' });
    },
  );

  it.each([
    ['missing refutation', (({ refutation: _refutation, ...value }) => value)(REFUTE_CASE)],
    ['zero assertions', { ...REFUTE_CASE, refutation: { ...REFUTE_CASE.refutation, assertions: [] } }],
    ['unknown refutation key', { ...REFUTE_CASE, refutation: { ...REFUTE_CASE.refutation, unknown: true } }],
    [
      'missing assertion key',
      {
        ...REFUTE_CASE,
        refutation: {
          ...REFUTE_CASE.refutation,
          assertions: [(({ verdict: _verdict, ...assertion }) => assertion)(REFUTE_CASE.refutation.assertions[0])],
        },
      },
    ],
    [
      'unknown assertion key',
      {
        ...REFUTE_CASE,
        refutation: {
          ...REFUTE_CASE.refutation,
          assertions: [{ ...REFUTE_CASE.refutation.assertions[0], unknown: true }],
        },
      },
    ],
    [
      'unknown assertion verdict',
      {
        ...REFUTE_CASE,
        refutation: {
          ...REFUTE_CASE.refutation,
          assertions: [{ ...REFUTE_CASE.refutation.assertions[0], verdict: 'uncertain' }],
        },
      },
    ],
    [
      'too many assertions',
      {
        ...REFUTE_CASE,
        refutation: {
          ...REFUTE_CASE.refutation,
          assertions: Array.from({ length: 17 }, () => REFUTE_CASE.refutation.assertions[0]),
        },
      },
    ],
  ])('rejects a refute row with %s', async (_name, caseRow) => {
    const result = await read({ ...REFUTE_CASE_V1, cases: [caseRow] });

    expect(result).toEqual({ ok: false, reason: 'invalid-refutation' });
  });

  it('rejects a refute row with malformed evidence keys', async () => {
    const evidence = (({ excerpt: _excerpt, ...entry }) => entry)(REFUTE_CASE.refutation.assertions[0].evidence[0]);
    const result = await read({
      ...REFUTE_CASE_V1,
      cases: [
        {
          ...REFUTE_CASE,
          refutation: {
            ...REFUTE_CASE.refutation,
            assertions: [
              { ...REFUTE_CASE.refutation.assertions[0], evidence: Array.isArray(evidence) ? evidence : [evidence] },
            ],
          },
        },
      ],
    });

    expect(result).toEqual({ ok: false, reason: 'malformed-refutation-evidence' });
  });

  it('rejects a refute row with too many evidence entries', async () => {
    const result = await read({
      ...REFUTE_CASE_V1,
      cases: [
        {
          ...REFUTE_CASE,
          refutation: {
            ...REFUTE_CASE.refutation,
            assertions: [
              {
                ...REFUTE_CASE.refutation.assertions[0],
                evidence: Array.from({ length: 9 }, () => REFUTE_CASE.refutation.assertions[0].evidence[0]),
              },
            ],
          },
        },
      ],
    });

    expect(result).toEqual({ ok: false, reason: 'invalid-refutation' });
  });

  it('rejects a refute row with zero evidence entries', async () => {
    const result = await read({
      ...REFUTE_CASE_V1,
      cases: [
        {
          ...REFUTE_CASE,
          refutation: {
            ...REFUTE_CASE.refutation,
            assertions: [{ ...REFUTE_CASE.refutation.assertions[0], evidence: [] }],
          },
        },
      ],
    });

    expect(result).toEqual({ ok: false, reason: 'invalid-refutation' });
  });

  it.each([
    ['missing exact top-level key', (({ cases, ...value }) => value)(CASE_V1), 'invalid-top-level-keys'],
    ['duplicate exact top-level key', { ...CASE_V1, dispositions: [] }, 'invalid-top-level-keys'],
    ['unknown mode', { ...CASE_V1, mode: 'case-v3' }, 'unknown-mode'],
    ['unknown domain', { ...CASE_V1, domain: 'prd_audit' }, 'unknown-domain'],
    [
      'unknown source outcome',
      {
        ...CASE_V1,
        sourceOutcomes: [{ ...CASE_V1.sourceOutcomes[0], outcome: 'ignored' }],
      },
      'invalid-source-outcome',
    ],
    [
      'unknown case disposition',
      {
        ...CASE_V1,
        cases: [{ ...CASE_V1.cases[0], disposition: 'route' }],
      },
      'invalid-case-disposition',
    ],
    [
      'unknown confidence',
      {
        ...CASE_V1,
        cases: [{ ...CASE_V1.cases[0], confidence: 'certain' }],
      },
      'invalid-case-confidence',
    ],
    ['mixed legacy fields', { ...CASE_V1, dispositions: [] }, 'invalid-top-level-keys'],
    [
      'provider durable case id',
      {
        ...CASE_V1,
        cases: [{ ...CASE_V1.cases[0], caseId: 'provider-case-id' }],
      },
      'invalid-case-keys',
    ],
    [
      'provider durable effect id',
      {
        ...CASE_V1,
        cases: [{ ...CASE_V1.cases[0], effectId: 'provider-effect-id' }],
      },
      'invalid-case-keys',
    ],
    [
      'operator acceptance state',
      {
        ...CASE_V1,
        cases: [
          {
            ...CASE_V1.cases[0],
            operatorAcceptance: { origins: [{ sourceId: 'testQuality:finding-1', lapId: 'lap-1' }] },
          },
        ],
      },
      'operator-owned-acceptance',
    ],
    [
      'operator resolution state',
      {
        ...CASE_V1,
        cases: [
          {
            ...CASE_V1.cases[0],
            operatorResolution: {
              operator: 'operator',
              rationale: 'Accepted risk.',
              resolvedAt: '2026-10-21T00:00:00.000Z',
            },
          },
        ],
      },
      'operator-owned-resolution',
    ],
    [
      'carried source outcome',
      {
        ...CASE_V1,
        sourceOutcomes: [{ ...CASE_V1.sourceOutcomes[0], outcome: 'carried' }],
      },
      'operator-owned-carried-source-outcome',
    ],
    [
      'taskless action',
      {
        ...CASE_V1,
        cases: [{ ...CASE_V1.cases[0], effect: { kind: 'action', route: 'build', tasks: [] } }],
      },
      'invalid-action-effect',
    ],
    [
      'unjustified deferral',
      {
        ...CASE_V1,
        cases: [{ ...CASE_V1.cases[1], effect: { ...CASE_V1.cases[1].effect, exclusionRationale: '' } }],
      },
      'invalid-deferral-effect',
    ],
    [
      'refute deferral without an exclusion rationale key',
      {
        ...REFUTE_CASE_V1,
        cases: [
          { ...REFUTE_CASE, effect: { kind: 'deferral', title: 'Deferred follow-up', body: 'Track this later.' } },
        ],
      },
      'invalid-deferral-effect',
    ],
    [
      'refute deferral with an empty exclusion rationale',
      {
        ...REFUTE_CASE_V1,
        cases: [
          {
            ...REFUTE_CASE,
            effect: {
              kind: 'deferral',
              title: 'Deferred follow-up',
              body: 'Track this later.',
              exclusionRationale: '',
            },
          },
        ],
      },
      'invalid-deferral-effect',
    ],
    [
      'refute action effect',
      {
        ...REFUTE_CASE_V1,
        cases: [
          { ...REFUTE_CASE, effect: { kind: 'action', route: 'build', tasks: [{ title: 'Not a refute residual.' }] } },
        ],
      },
      'invalid-refute-effect',
    ],
  ])('rejects %s without exposing partial rows', async (_name, value, reason) => {
    const result = await read(value);

    expect(result).toEqual({ ok: false, reason });
  });
});
