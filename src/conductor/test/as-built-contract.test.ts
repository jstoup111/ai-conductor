// Covers: task:1, task:2, task:3, task:12
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  AS_BUILT_VERDICT_CONTRACT_VERSION,
  AS_BUILT_VERDICT_SCHEMA,
  hasCompleteAsBuiltCoverage,
  renderAsBuiltVerdictShape,
  resolveAsBuiltReferences,
  validateAsBuiltVerdict,
} from '../src/engine/as-built-contract.js';
import type { AsBuiltProviderVerdict } from '../src/engine/as-built-contract.js';

const dirs: string[] = [];

async function governingReferenceFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'as-built-contract-'));
  dirs.push(root);
  await mkdir(join(root, '.docs', 'decisions'), { recursive: true });
  await mkdir(join(root, '.docs', 'plans'), { recursive: true });
  await writeFile(
    join(root, '.docs', 'decisions', 'adr-approved.md'),
    [
      '# ADR: Approved architecture',
      '',
      'Status: APPROVED',
      '',
      '## Decision',
      '',
      '1. First decision.',
      '2. Second decision.',
      '3. Third decision.',
      '4. Fourth decision.',
      '5. Fifth decision, including D5.2 detail.',
      '',
      '### D5.2: Detail',
    ].join('\n'),
  );
  await writeFile(
    join(root, '.docs', 'decisions', 'adr-superseded.md'),
    ['# ADR: Superseded architecture', '', 'Status: SUPERSEDED', '', '## Decision', '', '1. Superseded decision.'].join(
      '\n',
    ),
  );
  await writeFile(
    join(root, '.docs', 'decisions', 'adr-atx.md'),
    [
      '# ADR: ATX-numbered architecture',
      '',
      'Status: APPROVED',
      '',
      '## Decision',
      '',
      '### 1. One.',
      '### 2. Two.',
      '### 3. Three.',
      '### 4. Four.',
    ].join('\n'),
  );
  await writeFile(
    join(root, '.docs', 'plans', 'feature.md'),
    ['### Task 1: First', '', '### Task 2: Second', '', '### Task 3: Third'].join('\n'),
  );
  return root;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected JSON Schema object');
  }
  return value as Record<string, unknown>;
}

function schemaWithConst(schema: unknown, value: string): Record<string, unknown> {
  const alternatives = object(schema).oneOf;
  if (!Array.isArray(alternatives)) throw new Error('expected oneOf alternatives');
  const match = alternatives.find((alternative) => {
    const properties = object(object(alternative).properties);
    return properties.kind !== undefined && object(properties.kind).const === value;
  });
  if (match === undefined) throw new Error(`expected ${value} alternative`);
  return object(match);
}

function everySchemaObjectIsClosed(schema: unknown): boolean {
  const source = object(schema);
  const nested = [
    ...Object.values(object(source.properties ?? {})),
    ...(source.items === undefined ? [] : [source.items]),
    ...(Array.isArray(source.oneOf) ? source.oneOf : []),
  ];
  return (source.type !== 'object' || source.additionalProperties === false) && nested.every(everySchemaObjectIsClosed);
}

function schemaPropertyNames(schema: unknown): string[] {
  const source = object(schema);
  return [
    ...Object.keys(object(source.properties ?? {})),
    ...Object.values(object(source.properties ?? {})).flatMap(schemaPropertyNames),
    ...(source.items === undefined ? [] : schemaPropertyNames(source.items)),
    ...(Array.isArray(source.oneOf) ? source.oneOf.flatMap(schemaPropertyNames) : []),
  ];
}

function schemaEnumMembers(schema: unknown): string[] {
  const source = object(schema);
  return [
    ...(Array.isArray(source.enum) ? source.enum.filter((value): value is string => typeof value === 'string') : []),
    ...Object.values(object(source.properties ?? {})).flatMap(schemaEnumMembers),
    ...(source.items === undefined ? [] : schemaEnumMembers(source.items)),
    ...(Array.isArray(source.oneOf) ? source.oneOf.flatMap(schemaEnumMembers) : []),
  ];
}

describe('as-built verdict contract', () => {
  it('renders the reviewer-facing shape from every schema property and enum member', () => {
    const rendered = renderAsBuiltVerdictShape(AS_BUILT_VERDICT_SCHEMA);

    for (const property of schemaPropertyNames(AS_BUILT_VERDICT_SCHEMA)) {
      expect(rendered).toContain(property);
    }
    for (const member of schemaEnumMembers(AS_BUILT_VERDICT_SCHEMA)) {
      expect(rendered).toContain(member);
    }
  });

  it('derives its fields only from the schema it receives', () => {
    const schema = {
      ...AS_BUILT_VERDICT_SCHEMA,
      properties: {
        ...AS_BUILT_VERDICT_SCHEMA.properties,
        reviewerContext: { type: 'string' },
      },
    };
    const rendered = renderAsBuiltVerdictShape(schema);

    expect(rendered).toContain('reviewerContext');
    expect(rendered).not.toContain('notInTheSchema');
  });

  // Covers: task:12
  it('publishes a frozen, closed schema with only the accepted verdict and finding-reference vocabularies', () => {
    const schema = object(AS_BUILT_VERDICT_SCHEMA);
    const verdict = object(object(schema.properties).verdict);
    const finding = object(object(object(schema.properties).findings).items);
    const reference = object(finding.properties).reference;
    const adrDecision = schemaWithConst(reference, 'adr-decision');
    const planTask = schemaWithConst(reference, 'plan-task');
    const referenceAlternatives = object(reference).oneOf;

    expect({
      frozen: Object.isFrozen(AS_BUILT_VERDICT_SCHEMA),
      closed: everySchemaObjectIsClosed(schema),
      verdicts: verdict.enum,
      findingClasses:
        object(finding.properties).class === undefined ? undefined : object(object(finding.properties).class).enum,
      references: Array.isArray(referenceAlternatives) ? referenceAlternatives.length : undefined,
      adrDecision: {
        properties: Object.keys(object(adrDecision.properties)),
        decision: object(object(adrDecision.properties).decision),
      },
      planTask: Object.keys(object(planTask.properties)),
    }).toEqual({
      frozen: true,
      closed: true,
      verdicts: ['APPROVED', 'APPROVED WITH DRIFT NOTES', 'PLAN_GAP', 'BLOCKED'],
      findingClasses: ['REMEDIABLE', 'DESIGN'],
      references: 2,
      adrDecision: {
        properties: ['kind', 'stem', 'decision'],
        decision: { type: 'integer' },
      },
      planTask: ['kind', 'taskId'],
    });
    expect({
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      findingProperties: Object.keys(object(finding.properties)),
    }).toEqual({
      version: 'v2',
      findingProperties: ['class', 'reference', 'summary'],
    });
  });

  it('accepts an APPROVED verdict with production reachability', () => {
    const verdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'APPROVED',
      reachability: [
        {
          primitive: 'validateAsBuiltVerdict',
          callerChain: ['AsBuiltReviewStep.run', 'validateAsBuiltVerdict'],
        },
      ],
      driftNotes: [],
    };

    expect(validateAsBuiltVerdict(verdict)).toEqual({ ok: true, verdict });
  });

  it('accepts drift notes that retain an UNEXERCISED primitive and observation signature', () => {
    const verdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'APPROVED WITH DRIFT NOTES',
      reachability: [],
      driftNotes: [
        {
          note: 'The deployed event has not yet been observed.',
          unexercised: { primitive: 'emitVerdictFreshness', signature: 'verdict_freshness' },
        },
      ],
    };

    expect(validateAsBuiltVerdict(verdict)).toMatchObject({
      ok: true,
      verdict: { driftNotes: [{ unexercised: { primitive: 'emitVerdictFreshness', signature: 'verdict_freshness' } }] },
    });
  });

  it('accepts a delivered PLAN_GAP with its affected outcome', () => {
    const verdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'PLAN_GAP',
      reachability: [],
      driftNotes: [],
      outcomeDelivered: true,
      affectedOutcome: 'The sealed criterion needs an unplanned delivery path.',
    };

    expect(validateAsBuiltVerdict(verdict)).toMatchObject({
      ok: true,
      verdict: { verdict: 'PLAN_GAP', outcomeDelivered: true, affectedOutcome: verdict.affectedOutcome },
    });
  });

  it('accepts a DESIGN-only BLOCKED finding without a governing reference', () => {
    const verdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [{ class: 'DESIGN', summary: 'The approved design cannot deliver the outcome.' }],
      violations: 'The approved design conflicts with the sealed outcome.',
      resolution: 'A human must approve a superseding design.',
    };

    expect(validateAsBuiltVerdict(verdict)).toMatchObject({
      ok: true,
      verdict: { verdict: 'BLOCKED', findings: [{ class: 'DESIGN' }] },
    });
  });

  it('rejects a BLOCKED verdict with no blocking finding as an incomplete review, not a verdict', () => {
    // Shape observed from Codex on execute-routed-late-gate-repairs-on-the-stack-leaf and
    // run-command-backed-custom-steps-before-the-build-p (#3887): a review that could not
    // complete its obligations reported BLOCKED with nothing to repair.
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        findings: [],
        violations: 'Review incomplete: the remaining assigned obligations have not been verified.',
        resolution: 'Complete the read-only review of all assigned obligations before accepting this gate.',
      }),
    ).toEqual({
      ok: false,
      field: 'findings',
      requirement:
        'BLOCKED requires at least one blocking finding; a review that has not verified its obligations is incomplete, not BLOCKED',
    });
  });

  // Covers: task:12
  it('rejects a provider-supplied finding id as an unsupported schema field', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        findings: [{ id: 'provider-minted', class: 'DESIGN', summary: 'The engine owns persisted finding ids.' }],
        violations: 'The provider attempted to author engine-owned identity.',
        resolution: 'Return the finding judgment without an id.',
      }),
    ).toEqual({
      ok: false,
      field: 'findings[0].id',
      requirement: 'provider finding ids are not permitted; the engine stamps persisted ids',
    });
  });

  it('accepts an empty caller chain as the unreachable record of a BLOCKED verdict', () => {
    // Shape observed from Codex on link-intake-depends-on-with-a-typed-issue-id: the unreachable
    // primitive is listed with no chain and blocked by a DESIGN finding.
    const verdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [
        {
          primitive: 'fileIntakeIssue',
          callerChain: ['skills/intake/scripts/intake-file:12', 'intake-file-cli.ts:119'],
        },
        { primitive: 'createGithubTrackerClient().addIssueDependency', callerChain: [] },
      ],
      driftNotes: [],
      findings: [{ class: 'DESIGN', summary: 'Every invocation is test-only.' }],
      violations: 'One unreachable production rung.',
      resolution: 'Wire or remove the method.',
    };

    expect(validateAsBuiltVerdict(verdict)).toMatchObject({
      ok: true,
      verdict: { verdict: 'BLOCKED', reachability: verdict.reachability },
    });
  });

  it('drops blank caller-chain hops and treats an all-blank chain as unreachable', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [
          { primitive: 'wired', callerChain: ['bin/conduct:1', ' ', 'step-runners.ts:10'] },
          { primitive: 'unwired', callerChain: [''] },
        ],
        driftNotes: [],
        findings: [{ class: 'DESIGN', summary: 'unwired has no production caller.' }],
        violations: 'One unreachable production rung.',
        resolution: 'Wire it.',
      }),
    ).toMatchObject({
      ok: true,
      verdict: {
        reachability: [
          { primitive: 'wired', callerChain: ['bin/conduct:1', 'step-runners.ts:10'] },
          { primitive: 'unwired', callerChain: [] },
        ],
      },
    });
  });

  it.each(['APPROVED', 'APPROVED WITH DRIFT NOTES', 'PLAN_GAP'] as const)(
    'rejects an unreachable primitive on a %s verdict instead of admitting it as reachable',
    (verdict) => {
      expect(
        validateAsBuiltVerdict({
          version: AS_BUILT_VERDICT_CONTRACT_VERSION,
          verdict,
          reachability: [{ primitive: 'addIssueDependency', callerChain: [] }],
          driftNotes: [],
          ...(verdict === 'PLAN_GAP' ? { outcomeDelivered: true, affectedOutcome: 'The sealed outcome.' } : {}),
        }),
      ).toEqual({
        ok: false,
        field: 'reachability[0].callerChain',
        requirement: 'an empty caller chain records an unreachable primitive, which requires a BLOCKED verdict',
      });
    },
  );

  it('rejects a caller chain that is not an array of strings', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [{ primitive: 'addIssueDependency', callerChain: ['bin/conduct:1', 7] }],
        driftNotes: [],
        findings: [{ class: 'DESIGN', summary: 'x' }],
        violations: 'v',
        resolution: 'r',
      }),
    ).toEqual({
      ok: false,
      field: 'reachability[0].callerChain',
      requirement:
        'an array of caller strings is required; use an empty array only for a primitive with no production caller',
    });
  });

  it('exports a verdict-discriminated union with arm-specific fields', () => {
    expectTypeOf<Extract<AsBuiltProviderVerdict, { verdict: 'PLAN_GAP' }>>().toHaveProperty('outcomeDelivered');
    expectTypeOf<
      Extract<Exclude<AsBuiltProviderVerdict, { verdict: 'PLAN_GAP' }>, Record<'outcomeDelivered', unknown>>
    >().toEqualTypeOf<never>();
    expectTypeOf<Extract<AsBuiltProviderVerdict, { verdict: 'BLOCKED' }>>().toHaveProperty('findings');
    expectTypeOf<
      Extract<Exclude<AsBuiltProviderVerdict, { verdict: 'BLOCKED' }>, Record<'findings', unknown>>
    >().toEqualTypeOf<never>();
  });

  it('rejects a PLAN_GAP without its boolean outcomeDelivered flag', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'PLAN_GAP',
        reachability: [],
        driftNotes: [],
        affectedOutcome: 'The sealed criterion needs an unplanned delivery path.',
      }),
    ).toEqual({ ok: false, field: 'outcomeDelivered', requirement: 'a boolean is required' });
  });

  it('rejects findings on an APPROVED verdict', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'APPROVED',
        reachability: [],
        driftNotes: [],
        findings: [{ class: 'DESIGN', summary: 'An approval that still lists a finding.' }],
      }),
    ).toEqual({
      ok: false,
      field: 'findings',
      requirement: 'findings are not permitted for an APPROVED verdict',
    });
  });

  it('rejects a REMEDIABLE finding without a governing reference', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        findings: [{ class: 'REMEDIABLE', summary: 'The fix must follow an approved decision.' }],
        violations: 'The delivery violates an approved decision.',
        resolution: 'Apply the governing remediation.',
      }),
    ).toEqual({
      ok: false,
      field: 'findings[0].reference',
      requirement: 'a governing reference is required for a REMEDIABLE finding',
    });
  });

  it('rejects a dotted ADR decision identifier', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        findings: [
          {
            class: 'REMEDIABLE',
            reference: { kind: 'adr-decision', stem: 'approved-design', decision: '5.2' },
            summary: 'The fix must follow an approved decision.',
          },
        ],
        violations: 'The delivery violates an approved decision.',
        resolution: 'Apply the governing remediation.',
      }),
    ).toEqual({
      ok: false,
      field: 'findings[0].reference.decision',
      requirement: 'a whole-number decision id is required',
    });
  });

  it('rejects an unknown verdict with the admitted verdict values', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'UNDECIDED',
        reachability: [],
        driftNotes: [],
      }),
    ).toEqual({
      ok: false,
      field: 'verdict',
      requirement: 'one of APPROVED, APPROVED WITH DRIFT NOTES, PLAN_GAP, BLOCKED is required',
    });
  });

  it('rejects an unknown finding class with the admitted finding classes', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        findings: [{ class: 'UNSUPPORTED', summary: 'The declared class is not part of the contract.' }],
        violations: 'The delivery violates an approved decision.',
        resolution: 'Apply the governing remediation.',
      }),
    ).toEqual({
      ok: false,
      field: 'findings[0].class',
      requirement: 'one of REMEDIABLE or DESIGN is required',
    });
  });

  it('drops PLAN_GAP outcome fields a provider filled on a BLOCKED verdict', () => {
    const finding = { class: 'DESIGN', summary: 'Abort is not wired.' };
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        outcomeDelivered: false,
        affectedOutcome: 'Story 5 abort is not delivered.',
        findings: [finding],
        violations: 'Abort has no production caller.',
        resolution: 'Wire abort.',
      }),
    ).toEqual({
      ok: true,
      verdict: {
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        findings: [finding],
        violations: 'Abort has no production caller.',
        resolution: 'Wire abort.',
      },
    });
  });

  it.each(['APPROVED', 'APPROVED WITH DRIFT NOTES'])(
    'drops outcome fields and empty BLOCKED fields on an %s verdict',
    (verdict) => {
      expect(
        validateAsBuiltVerdict({
          version: AS_BUILT_VERDICT_CONTRACT_VERSION,
          verdict,
          reachability: [],
          driftNotes: [],
          outcomeDelivered: true,
          affectedOutcome: 'Delivered.',
          findings: [],
          violations: '',
          resolution: null,
        }),
      ).toEqual({
        ok: true,
        verdict: { version: AS_BUILT_VERDICT_CONTRACT_VERSION, verdict, reachability: [], driftNotes: [] },
      });
    },
  );

  it.each(['APPROVED', 'APPROVED WITH DRIFT NOTES'])(
    'rejects an %s verdict that reports an undelivered outcome',
    (verdict) => {
      expect(
        validateAsBuiltVerdict({
          version: AS_BUILT_VERDICT_CONTRACT_VERSION,
          verdict,
          reachability: [],
          driftNotes: [],
          outcomeDelivered: false,
          affectedOutcome: 'Story 3 is not delivered.',
        }),
      ).toEqual({
        ok: false,
        field: 'outcomeDelivered',
        requirement: `an undelivered outcome contradicts an ${verdict} verdict; use PLAN_GAP or BLOCKED`,
      });
    },
  );

  it('drops BLOCKED prose on a PLAN_GAP verdict but keeps rejecting non-empty findings', () => {
    const planGap = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'PLAN_GAP',
      reachability: [],
      driftNotes: [],
      outcomeDelivered: false,
      affectedOutcome: 'Story 2 is undelivered.',
    };
    expect(validateAsBuiltVerdict({ ...planGap, findings: [], violations: null, resolution: '' })).toEqual({
      ok: true,
      verdict: planGap,
    });
    expect(validateAsBuiltVerdict({ ...planGap, violations: 'Something is wrong.', resolution: 'Fix it.' })).toEqual({
      ok: true,
      verdict: planGap,
    });
    expect(
      validateAsBuiltVerdict({
        ...planGap,
        findings: [{ class: 'REMEDIABLE', reference: { kind: 'plan-task', taskId: '2' }, summary: 'Wire it.' }],
      }),
    ).toMatchObject({ ok: false, field: 'findings' });
  });

  // Codex strict mode fills every flat-schema field, so an approval arrives carrying
  // explanatory violation/resolution prose; that prose is not a contradiction.
  it.each(['APPROVED', 'APPROVED WITH DRIFT NOTES'])('drops non-empty BLOCKED prose on an %s verdict', (verdict) => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict,
        reachability: [],
        driftNotes: [],
        findings: [],
        violations: 'None.',
        resolution: 'No action required.',
      }),
    ).toEqual({
      ok: true,
      verdict: { version: AS_BUILT_VERDICT_CONTRACT_VERSION, verdict, reachability: [], driftNotes: [] },
    });
  });

  it('rejects an unknown top-level key with the admitted APPROVED keys', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'APPROVED',
        reachability: [],
        driftNotes: [],
        unexplained: true,
      }),
    ).toEqual({
      ok: false,
      field: 'unexplained',
      requirement: 'only version, verdict, reachability, and driftNotes are permitted for an APPROVED verdict',
    });
  });

  it('resolves REMEDIABLE ADR and active-plan task references', async () => {
    const root = await governingReferenceFixture();
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        {
          class: 'REMEDIABLE',
          reference: { kind: 'adr-decision', stem: 'adr-approved', decision: 4 },
          summary: 'Apply the approved fourth decision.',
        },
        {
          class: 'REMEDIABLE',
          reference: { kind: 'plan-task', taskId: '2' },
          summary: 'Complete the active second task.',
        },
      ],
      violations: 'The implementation misses both governing obligations.',
      resolution: 'Apply the approved ADR and active-plan task.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toEqual({ ok: true, verdict });
  });

  // Covers: task:3
  it('resolves ATX-numbered ADR decisions and rejects undeclared ones', async () => {
    const root = await governingReferenceFixture();
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        {
          class: 'REMEDIABLE',
          reference: { kind: 'adr-decision', stem: 'adr-atx', decision: 4 },
          summary: 'Apply the fourth ATX decision.',
        },
      ],
      violations: 'The implementation misses its governing decision.',
      resolution: 'Apply the approved decision.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toEqual({ ok: true, verdict });
    await expect(
      resolveAsBuiltReferences(
        {
          ...verdict,
          findings: [{ ...verdict.findings[0]!, reference: { kind: 'adr-decision', stem: 'adr-atx', decision: 9 } }],
        },
        root,
      ),
    ).resolves.toEqual({
      ok: false,
      field: 'findings[0].reference.decision',
      requirement: 'one of ADR adr-atx declared decision ids 1, 2, 3, 4 is required',
    });
  });

  it('rejects a reference to a SUPERSEDED ADR', async () => {
    const root = await governingReferenceFixture();
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        {
          class: 'REMEDIABLE',
          reference: { kind: 'adr-decision', stem: 'adr-superseded', decision: 1 },
          summary: 'Follow superseded work.',
        },
      ],
      violations: 'The implementation is governed by a superseded ADR.',
      resolution: 'Use a current ADR.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toEqual({
      ok: false,
      field: 'findings[0].reference.stem',
      requirement: 'an ADR with status APPROVED is required; adr-superseded has status SUPERSEDED',
    });
  });

  it('rejects an undeclared ADR decision with the declared decision ids', async () => {
    const root = await governingReferenceFixture();
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        {
          class: 'REMEDIABLE',
          reference: { kind: 'adr-decision', stem: 'adr-approved', decision: 9 },
          summary: 'Follow a missing decision.',
        },
      ],
      violations: 'The implementation cites no declared decision.',
      resolution: 'Use a declared decision.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toEqual({
      ok: false,
      field: 'findings[0].reference.decision',
      requirement: 'one of ADR adr-approved declared decision ids 1, 2, 3, 4, 5 is required',
    });
  });

  it('resolves task references against the named feature plan when the repository holds several plans', async () => {
    const root = await governingReferenceFixture();
    await writeFile(join(root, '.docs', 'plans', 'other-feature.md'), '### Task 9: Elsewhere\n');
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        { class: 'REMEDIABLE', reference: { kind: 'plan-task', taskId: '2' }, summary: 'Complete the second task.' },
      ],
      violations: 'The second task is unreached.',
      resolution: 'Wire the second task.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toMatchObject({ ok: false });
    await expect(resolveAsBuiltReferences(verdict, root, '.docs/plans/feature.md')).resolves.toEqual({
      ok: true,
      verdict,
    });
  });

  it('resolves a task- prefixed reference and returns the canonical task id', async () => {
    const root = await governingReferenceFixture();
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        {
          class: 'REMEDIABLE',
          reference: { kind: 'plan-task', taskId: 'task-2' },
          summary: 'Complete the second task.',
        },
      ],
      violations: 'The second task is unreached.',
      resolution: 'Wire the second task.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toEqual({
      ok: true,
      verdict: { ...verdict, findings: [{ ...verdict.findings[0], reference: { kind: 'plan-task', taskId: '2' } }] },
    });
  });

  it('rejects a task- prefixed reference absent from the active plan, naming the bare id', async () => {
    const root = await governingReferenceFixture();
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        {
          class: 'REMEDIABLE',
          reference: { kind: 'plan-task', taskId: 'task-7' },
          summary: 'Complete an absent task.',
        },
      ],
      violations: 'The implementation cites no active task.',
      resolution: 'Use an active task.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toEqual({
      ok: false,
      field: 'findings[0].reference.taskId',
      requirement: 'plan task 7 is not declared by the active plan',
    });
  });

  it('rejects a task absent from the active plan', async () => {
    const root = await governingReferenceFixture();
    const verdict: AsBuiltProviderVerdict = {
      version: AS_BUILT_VERDICT_CONTRACT_VERSION,
      verdict: 'BLOCKED',
      reachability: [],
      driftNotes: [],
      findings: [
        { class: 'REMEDIABLE', reference: { kind: 'plan-task', taskId: '7' }, summary: 'Complete an absent task.' },
      ],
      violations: 'The implementation cites no active task.',
      resolution: 'Use an active task.',
    };

    await expect(resolveAsBuiltReferences(verdict, root)).resolves.toEqual({
      ok: false,
      field: 'findings[0].reference.taskId',
      requirement: 'plan task 7 is not declared by the active plan',
    });
  });

  // Covers: S5.1, S5.3
  it('requires explicit positive coverage for every requested architecture obligation', () => {
    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'APPROVED',
        reachability: [],
        driftNotes: [],
        coverage: [{ key: 'reachability:src/component.ts', references: ['src/component.ts'] }],
      }),
    ).toMatchObject({ ok: true });

    expect(
      validateAsBuiltVerdict({
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'APPROVED',
        reachability: [],
        driftNotes: [],
        coverage: [{ key: '', references: [] }],
      }),
    ).toEqual({
      ok: false,
      field: 'coverage[0].key',
      requirement: 'a non-empty assigned obligation key is required',
    });

    const assignment = [{ key: 'reachability:src/component.ts', references: [{ path: 'src/component.ts' }] }];
    expect(hasCompleteAsBuiltCoverage(undefined, assignment)).toBe(false);
    expect(hasCompleteAsBuiltCoverage([], assignment)).toBe(false);
    expect(
      hasCompleteAsBuiltCoverage([{ key: 'reachability:src/other.ts', references: ['src/component.ts'] }], assignment),
    ).toBe(false);
    expect(
      hasCompleteAsBuiltCoverage(
        [{ key: 'reachability:src/component.ts', references: ['src/component.ts'] }],
        assignment,
      ),
    ).toBe(true);
  });

  it('accepts complete key coverage whose evidence cites lines or prompt-rendered reference labels', () => {
    // References are engine-owned; the provider cites its own evidence, so
    // completeness must not depend on echoing the engine's reference strings.
    const assignment = [
      {
        key: 'adrCompliance:src/component.ts',
        references: [{ path: 'src/component.ts' }, { path: '.docs/decisions/adr-x.md' }],
      },
      { key: 'reachability:src/component.ts', references: [{ path: 'src/component.ts' }] },
    ];
    expect(
      hasCompleteAsBuiltCoverage(
        [
          { key: 'adrCompliance:src/component.ts', references: ['adr-x D1', 'src/component.ts:42'] },
          { key: 'reachability:src/component.ts', references: ['source:src/component.ts'] },
        ],
        assignment,
      ),
    ).toBe(true);
    expect(
      hasCompleteAsBuiltCoverage(
        [
          { key: 'adrCompliance:src/component.ts', references: ['adr-x D1'] },
          { key: 'adrCompliance:src/component.ts', references: ['src/component.ts:42'] },
        ],
        assignment,
      ),
    ).toBe(false);
  });
});
