import { dispatchGitGuard } from '../fixtures/dispatch-git-guard.js';

// Covers: task:10, task:13
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { InvokeOptions, InvokeResult, LLMProvider } from '../../src/execution/llm-provider.js';
import { ClaudeProvider } from '../../src/execution/claude-provider.js';
import { CodexProvider } from '../../src/execution/codex-provider.js';
import { toCodexStrictSchema } from '../../src/execution/codex-strict-schema.js';
import { AS_BUILT_VERDICT_SCHEMA, renderAsBuiltVerdictShape } from '../../src/engine/as-built-contract.js';
import { AS_BUILT_PROJECTION_VERSION, type AsBuiltProjection } from '../../src/engine/as-built-projection.js';
import { ConductorEventEmitter } from '../../src/engine/conductor-event-emitter.js';
import { writeVerdict } from '../../src/engine/gate-verdicts.js';
import { ModelAvailability } from '../../src/engine/model-availability.js';
import { CODEX_MODEL_POLICY, CLAUDE_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import { ProviderRuntimeSet } from '../../src/engine/provider-runtime.js';
import { ProviderSessionStore } from '../../src/engine/provider-session.js';
import { DefaultStepRunner } from '../../src/engine/step-runners.js';

const { buildProjection } = vi.hoisted(() => ({ buildProjection: vi.fn() }));

vi.mock('../../src/engine/as-built-projection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/engine/as-built-projection.js')>();
  return { ...actual, buildAsBuiltProjection: buildProjection };
});

const dirs: string[] = [];

const projection: AsBuiltProjection = {
  version: AS_BUILT_PROJECTION_VERSION,
  diff: {
    changedFiles: [{ path: 'src/example.ts', additions: 1, deletions: 0 }],
    hunks: ['+export const reviewed = true;'],
    omittedFiles: [],
  },
  tasks: [{ id: '10', doneWhen: ['the schema constrains the verdict'] }],
  storyCriteria: ['Story 1 happy: Given a projection, when reviewed, then it is bounded.'],
  policy: {
    reachability: { enabled: true, reason: 'all tiers' },
    planGap: { enabled: true, reason: 'all tiers' },
    adrCompliance: { enabled: true, reason: 'approved ADRs present' },
    diagramDrift: { enabled: false, reason: 'no diagrams' },
  },
  diagrams: [],
  governingAdrs: [],
  priorFindings: [],
  assignment: { version: 1, obligations: [] },
};

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function runtime(providerKey: 'claude' | 'codex', provider: LLMProvider): ProviderRuntimeSet {
  const policy = providerKey === 'claude' ? CLAUDE_MODEL_POLICY : CODEX_MODEL_POLICY;
  return new ProviderRuntimeSet([
    {
      key: providerKey,
      provider,
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      policy,
      builtIn: true,
      availability: new ModelAvailability(policy.modelFallbackLadder),
    },
  ]);
}

function runner(
  projectDir: string,
  providerKey: 'claude' | 'codex',
  provider: LLMProvider,
  mode: 'auto' | 'interactive' = 'auto',
  events?: ConductorEventEmitter,
) {
  const sessions = new ProviderSessionStore();
  const runtimes = runtime(providerKey, provider);
  return new DefaultStepRunner({ invoke: vi.fn() }, 'as-built-test', projectDir, {
    mode,
    config: { llm_provider: providerKey, steps: { architecture_review_as_built: { llm_provider: providerKey } } },
    configuredProviders: [providerKey],
    providerRuntimes: runtimes,
    sessionStore: sessions,
    ...(events === undefined ? {} : { events }),
    providerExecution: {
      configuredProviders: [providerKey],
      runtimes,
      sessions,
      prepareCandidateSelfHost: async () => {
        const home = join(projectDir, '.daemon', 'scratch', 'codex');
        if (providerKey === 'codex') mkdirSync(home, { recursive: true });
        return {
          executable: 'test-provider',
          env: providerKey === 'codex' ? { CODEX_HOME: home } : {},
          args: [],
          scratchRoot: projectDir,
          shipValidatorProtection: { kind: 'protected' as const, evidence: 'unit fixture: no child process runs' },
          teardown: async () => {
            if (providerKey === 'codex') await rm(home, { recursive: true, force: true });
          },
        };
      },
    },
  });
}

function approvedVerdict() {
  return {
    version: 'v2',
    verdict: 'APPROVED',
    reachability: [],
    driftNotes: [],
  };
}

function blockedVerdict() {
  return {
    version: 'v2',
    verdict: 'BLOCKED',
    reachability: [],
    driftNotes: [],
    findings: [
      { class: 'DESIGN', summary: 'The same finding is reported twice.' },
      { class: 'DESIGN', summary: 'The same finding is reported twice.' },
    ],
    violations: 'The implementation is blocked.',
    resolution: 'Repair the implementation.',
  };
}

describe('architecture_review_as_built native-schema dispatch', () => {
  it('passes the native schema, bounded projection, and schema-derived shape to the Claude adapter', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-claude-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const subprocess = vi.fn(async (_file: string, _args: string[]) => ({
      stdout: JSON.stringify({
        type: 'result',
        result: 'review complete',
        structured_output: JSON.stringify(approvedVerdict()),
      }),
      stderr: '',
      exitCode: 0,
    }));
    const adapter = new ClaudeProvider(dispatchGitGuard, undefined, subprocess as never);
    const invoke = vi.fn(adapter.invoke.bind(adapter));
    const provider: LLMProvider = { ...adapter, invoke };

    await runner(projectDir, 'claude', provider).run('architecture_review_as_built', { complexity_tier: 'M' });

    const options = invoke.mock.calls[0]?.[0] as InvokeOptions;
    const args = subprocess.mock.calls[0]?.[1] ?? [];
    const schemaIndex = args.indexOf('--json-schema');
    expect({
      nativeSchemaIdentity: options.nativeSchema === AS_BUILT_VERDICT_SCHEMA,
      interactive: options.interactive,
      adapterSchema: JSON.parse(args[schemaIndex + 1]!),
      skillCommand: options.prompt.startsWith('/architecture-review --as-built\n\n'),
      projectionBlocks: options.prompt.match(
        new RegExp(`AS-BUILT INPUT PROJECTION v${AS_BUILT_PROJECTION_VERSION}`, 'g'),
      )?.length,
      hasSchemaShape: options.prompt.includes(renderAsBuiltVerdictShape(AS_BUILT_VERDICT_SCHEMA)),
    }).toEqual({
      nativeSchemaIdentity: true,
      interactive: false,
      adapterSchema: AS_BUILT_VERDICT_SCHEMA,
      skillCommand: true,
      projectionBlocks: 1,
      hasSchemaShape: true,
    });
  });

  it('reports a replay-driven full as-built dispatch with its full scope and reason', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-full-replay-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const subprocess = vi.fn(async (_file: string, _args: string[]) => ({
      stdout: JSON.stringify({
        type: 'result',
        result: 'review complete',
        structured_output: JSON.stringify(approvedVerdict()),
      }),
      stderr: '',
      exitCode: 0,
    }));
    const adapter = new ClaudeProvider(dispatchGitGuard, undefined, subprocess as never);
    const provider: LLMProvider = { ...adapter, invoke: adapter.invoke.bind(adapter) };
    const events = new ConductorEventEmitter();
    const assignments: unknown[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      assignments.push(event);
    });
    await writeVerdict(projectDir, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'as-built-full-replay',
        status: 'applied',
        transition: { preserved: [], invalidated: ['architecture_review_as_built'], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      },
    });

    await runner(projectDir, 'claude', provider, 'auto', events).run('architecture_review_as_built', {
      complexity_tier: 'M',
    });

    expect(assignments).toEqual([
      expect.objectContaining({
        gate: 'architecture_review_as_built',
        owner: { kind: 'feature' },
        scope: 'full',
        reason: 'no retainable prior approval',
      }),
    ]);
  });

  it('writes the Codex schema under the invocation scratch home and removes it after dispatch', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-codex-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    let schemaPath: string | undefined;
    let schemaBytes: string | undefined;
    const subprocess = vi.fn(async (_file: string, args: readonly string[]) => {
      const index = args.indexOf('--output-schema');
      schemaPath = index === -1 ? undefined : args[index + 1];
      schemaBytes = schemaPath === undefined ? undefined : await readFile(schemaPath, 'utf8');
      return {
        stdout: [
          JSON.stringify({
            type: 'item.completed',
            item: { type: 'agent_message', text: JSON.stringify(approvedVerdict()) },
          }),
          JSON.stringify({ type: 'turn.completed' }),
        ].join('\n'),
        stderr: '',
        exitCode: 0,
      };
    });
    const adapter = new CodexProvider(
      dispatchGitGuard,
      async () => ({
        stdout: JSON.stringify({
          schemaVersion: 1,
          auth: { selectedMode: 'cached-login', configured: true },
          transport: { authenticated: true },
        }),
        exitCode: 0,
      }),
      'codex',
      undefined,
      subprocess as never,
    );
    const invoke = vi.fn(adapter.invoke.bind(adapter));
    const provider: LLMProvider = { ...adapter, invoke };

    await runner(projectDir, 'codex', provider).run('architecture_review_as_built', { complexity_tier: 'M' });

    const options = invoke.mock.calls[0]?.[0] as InvokeOptions;
    expect({
      nativeSchemaIdentity: options.nativeSchema === AS_BUILT_VERDICT_SCHEMA,
      interactive: options.interactive,
      schemaUnderScratch: schemaPath?.startsWith(join(projectDir, '.daemon', 'scratch')) ?? false,
      schema: JSON.parse(schemaBytes!),
      scratchRemoved: await access(schemaPath!)
        .then(() => false)
        .catch(() => true),
    }).toEqual({
      nativeSchemaIdentity: true,
      interactive: false,
      schemaUnderScratch: true,
      schema: toCodexStrictSchema(AS_BUILT_VERDICT_SCHEMA),
      scratchRemoved: true,
    });
  });

  it('keeps the as-built native-schema invocation non-interactive in interactive conductor mode', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-interactive-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const invoke = vi.fn(async (_options: InvokeOptions): Promise<InvokeResult> => ({
      success: true,
      output: 'review complete',
      exitCode: 0,
      finalStructuredResult: approvedVerdict(),
    }));
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };

    await runner(projectDir, 'claude', provider, 'interactive').run('architecture_review_as_built', {
      complexity_tier: 'M',
    });

    const options = invoke.mock.calls[0]?.[0] as InvokeOptions;
    expect({
      interactive: options.interactive,
      nativeSchemaIdentity: options.nativeSchema === AS_BUILT_VERDICT_SCHEMA,
    }).toEqual({
      interactive: false,
      nativeSchemaIdentity: true,
    });
  });

  it('persists identical typed verdict content for Claude and Codex structured results', async () => {
    const claudeDir = await mkdtemp(join(tmpdir(), 'as-built-parity-claude-'));
    const codexDir = await mkdtemp(join(tmpdir(), 'as-built-parity-codex-'));
    dirs.push(claudeDir, codexDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const verdict = approvedVerdict();
    const claudeInvoke = vi.fn(async (_options: InvokeOptions): Promise<InvokeResult> => ({
      success: true,
      output: 'review complete',
      exitCode: 0,
      finalStructuredResult: verdict,
    }));
    const codexInvoke = vi.fn(async (_options: InvokeOptions): Promise<InvokeResult> => ({
      success: true,
      output: 'review complete',
      exitCode: 0,
      finalStructuredResult: verdict,
    }));
    const provider = (invoke: typeof claudeInvoke): LLMProvider => ({
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    });

    const claudeResult = await runner(claudeDir, 'claude', provider(claudeInvoke)).run(
      'architecture_review_as_built',
      { complexity_tier: 'M' },
      { runId: 'claude-attempt' },
    );
    const codexResult = await runner(codexDir, 'codex', provider(codexInvoke)).run(
      'architecture_review_as_built',
      { complexity_tier: 'M' },
      { runId: 'codex-attempt' },
    );
    expect([claudeResult, codexResult]).toEqual([
      expect.objectContaining({ success: true }),
      expect.objectContaining({ success: true }),
    ]);

    const withoutAttemptId = (value: Record<string, unknown>) => {
      const { attemptId: _attemptId, ...content } = value;
      return content;
    };
    const claudePersisted = JSON.parse(
      await readFile(join(claudeDir, '.pipeline', 'architecture-review-as-built.json'), 'utf8'),
    );
    const codexPersisted = JSON.parse(
      await readFile(join(codexDir, '.pipeline', 'architecture-review-as-built.json'), 'utf8'),
    );
    expect(withoutAttemptId(claudePersisted)).toEqual(withoutAttemptId(codexPersisted));

    const claudeOptions = claudeInvoke.mock.calls[0]?.[0] as InvokeOptions;
    const codexOptions = codexInvoke.mock.calls[0]?.[0] as InvokeOptions;
    expect({
      sameNativeSchema: claudeOptions.nativeSchema === codexOptions.nativeSchema,
      nativeSchema: claudeOptions.nativeSchema,
      interactive: [claudeOptions.interactive, codexOptions.interactive],
    }).toEqual({
      sameNativeSchema: true,
      nativeSchema: AS_BUILT_VERDICT_SCHEMA,
      interactive: [false, false],
    });
  });

  // Covers: task:12
  // Covers: task:3
  it('stamps identical provider findings with distinct attempt-qualified ids', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-finding-stamps-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const invoke = vi.fn(async (): Promise<InvokeResult> => ({
      success: true,
      output: 'review complete',
      exitCode: 0,
      finalStructuredResult: blockedVerdict(),
    }));
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };

    await runner(projectDir, 'claude', provider).run(
      'architecture_review_as_built',
      { complexity_tier: 'M' },
      { runId: 'attempt:one' },
    );

    const persisted = JSON.parse(
      await readFile(join(projectDir, '.pipeline', 'architecture-review-as-built.json'), 'utf8'),
    );
    expect(persisted.verdict.findings).toEqual([
      { id: 'as-built:attempt%3Aone:1', class: 'DESIGN', summary: 'The same finding is reported twice.' },
      { id: 'as-built:attempt%3Aone:2', class: 'DESIGN', summary: 'The same finding is reported twice.' },
    ]);
  });

  // Covers: task:12
  it('stamps equal finding ordinals differently in separate attempts', async () => {
    const firstDir = await mkdtemp(join(tmpdir(), 'as-built-first-attempt-'));
    const secondDir = await mkdtemp(join(tmpdir(), 'as-built-second-attempt-'));
    dirs.push(firstDir, secondDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const provider = (): LLMProvider => ({
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke: vi.fn(async (): Promise<InvokeResult> => ({
        success: true,
        output: 'review complete',
        exitCode: 0,
        finalStructuredResult: blockedVerdict(),
      })),
    });

    await runner(firstDir, 'claude', provider()).run(
      'architecture_review_as_built',
      { complexity_tier: 'M' },
      { runId: 'attempt-one' },
    );
    await runner(secondDir, 'claude', provider()).run(
      'architecture_review_as_built',
      { complexity_tier: 'M' },
      { runId: 'attempt-two' },
    );

    const first = JSON.parse(await readFile(join(firstDir, '.pipeline', 'architecture-review-as-built.json'), 'utf8'));
    const second = JSON.parse(
      await readFile(join(secondDir, '.pipeline', 'architecture-review-as-built.json'), 'utf8'),
    );
    expect(first.verdict.findings[0].id).toBe('as-built:attempt-one:1');
    expect(second.verdict.findings[0].id).toBe('as-built:attempt-two:1');
    expect(first.verdict.findings[0].id).not.toBe(second.verdict.findings[0].id);
  });

  it('returns a projection fault without invoking a provider', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-projection-fault-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: false, fault: { dimension: 'plan-tasks', actual: 5, limit: 4 } });
    const invoke = vi.fn(async (): Promise<InvokeResult> => ({ success: true, output: 'must not run', exitCode: 0 }));
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };

    const result = await runner(projectDir, 'claude', provider).run('architecture_review_as_built', {
      complexity_tier: 'M',
    });

    expect({ result, invokeCalls: invoke.mock.calls.length }).toEqual({
      result: {
        success: false,
        output: 'as-built input projection fault: plan-tasks (actual 5, limit 4)',
        asBuiltFault: {
          kind: 'input',
          reason: 'as-built input projection fault: plan-tasks (actual 5, limit 4)',
        },
      },
      invokeCalls: 0,
    });
  });

  // Covers: S5.1, S5.3
  it('refuses a scoped clean result that omits an assigned architecture obligation', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-scoped-coverage-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({
      ok: true,
      projection: {
        ...projection,
        assignment: {
          version: 1,
          obligations: [
            {
              key: 'reachability:src/first.ts',
              check: 'reachability',
              component: 'src/first.ts',
              references: [{ kind: 'source', path: 'src/first.ts' }],
            },
            {
              key: 'reachability:src/second.ts',
              check: 'reachability',
              component: 'src/second.ts',
              references: [{ kind: 'source', path: 'src/second.ts' }],
            },
          ],
        },
      },
    });
    const invoke = vi.fn(async (): Promise<InvokeResult> => ({
      success: true,
      output: 'review complete',
      exitCode: 0,
      finalStructuredResult: {
        ...approvedVerdict(),
        coverage: [{ key: 'reachability:src/first.ts', references: ['src/first.ts'] }],
      },
    }));
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };

    await expect(
      runner(projectDir, 'claude', provider).run('architecture_review_as_built', { complexity_tier: 'M' }),
    ).resolves.toMatchObject({
      success: false,
      output:
        'structured-result-rejected: coverage: every assigned architecture obligation requires current positive coverage',
    });
    await expect(access(join(projectDir, '.pipeline', 'architecture-review-as-built.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('requires complete coverage for a delivered plan gap and persists its engine-owned replay authority', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-plan-gap-coverage-'));
    dirs.push(projectDir);
    const scopedProjection = {
      ...projection,
      assignment: {
        version: 1 as const,
        obligations: [
          {
            key: 'planGap:src/example.ts',
            check: 'planGap' as const,
            component: 'src/example.ts',
            references: [{ kind: 'source' as const, path: 'src/example.ts' }],
          },
        ],
      },
    };
    buildProjection.mockResolvedValue({ ok: true, projection: scopedProjection });
    const invoke = vi
      .fn<LLMProvider['invoke']>()
      .mockResolvedValueOnce({
        success: true,
        output: 'review complete',
        exitCode: 0,
        finalStructuredResult: {
          version: 'v2',
          verdict: 'PLAN_GAP',
          reachability: [],
          driftNotes: [],
          outcomeDelivered: true,
          affectedOutcome: 'The delivered result needs an explicit plan record.',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        output: 'review complete',
        exitCode: 0,
        finalStructuredResult: {
          version: 'v2',
          verdict: 'PLAN_GAP',
          reachability: [],
          driftNotes: [],
          outcomeDelivered: true,
          affectedOutcome: 'The delivered result needs an explicit plan record.',
          coverage: [{ key: 'planGap:src/example.ts', references: ['src/example.ts'] }],
        },
      });
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };

    await expect(
      runner(projectDir, 'claude', provider).run('architecture_review_as_built', { complexity_tier: 'M' }),
    ).resolves.toMatchObject({
      success: false,
      output:
        'structured-result-rejected: coverage: every assigned architecture obligation requires current positive coverage',
    });
    await expect(
      runner(projectDir, 'claude', provider).run('architecture_review_as_built', { complexity_tier: 'M' }),
    ).resolves.toMatchObject({ success: true });
    expect(
      JSON.parse(await readFile(join(projectDir, '.pipeline', 'architecture-review-as-built.json'), 'utf8')),
    ).toMatchObject({
      verdict: { verdict: 'PLAN_GAP', outcomeDelivered: true },
      reviewCoverage: { units: [{ key: 'planGap:src/example.ts' }] },
    });
  });

  // Covers: task:13
  it('reassesses a caller-affected obligation while retaining a proven independent component', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-scoped-retention-'));
    dirs.push(projectDir);
    const both = {
      ...projection,
      assignment: {
        version: 1 as const,
        obligations: [
          {
            key: 'reachability:src/first.ts',
            check: 'reachability' as const,
            component: 'src/first.ts',
            references: [{ kind: 'source' as const, path: 'src/first.ts' }],
          },
          {
            key: 'reachability:src/second.ts',
            check: 'reachability' as const,
            component: 'src/second.ts',
            references: [{ kind: 'source' as const, path: 'src/second.ts' }],
          },
        ],
      },
    };
    const firstOnly = {
      ...both,
      assignment: {
        version: 1 as const,
        obligations: both.assignment.obligations.map((obligation) =>
          obligation.key === 'reachability:src/first.ts'
            ? {
                ...obligation,
                // The caller is current engine-owned evidence: it makes this
                // obligation a genuine re-review rather than a bare mock subset.
                references: [
                  { kind: 'source' as const, path: 'src/first.ts' },
                  { kind: 'source' as const, path: 'src/caller.ts' },
                ],
              }
            : obligation,
        ),
      },
    };
    buildProjection
      .mockResolvedValueOnce({ ok: true, projection: both })
      .mockResolvedValueOnce({ ok: true, projection: firstOnly });
    const invoke = vi
      .fn<LLMProvider['invoke']>()
      .mockResolvedValueOnce({
        success: true,
        output: 'initial',
        exitCode: 0,
        finalStructuredResult: {
          ...approvedVerdict(),
          coverage: [
            { key: 'reachability:src/first.ts', references: ['src/first.ts'] },
            { key: 'reachability:src/second.ts', references: ['src/second.ts'] },
          ],
        },
      })
      .mockResolvedValueOnce({
        success: true,
        output: 'caller changed',
        exitCode: 0,
        finalStructuredResult: {
          ...approvedVerdict(),
          coverage: [{ key: 'reachability:src/first.ts', references: ['src/first.ts', 'src/caller.ts'] }],
        },
      });
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };
    const events = new ConductorEventEmitter();
    const scopedAssignments: unknown[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      scopedAssignments.push(event);
    });
    const subject = runner(projectDir, 'claude', provider, 'auto', events);
    await expect(
      subject.run('architecture_review_as_built', { complexity_tier: 'M' }, { runId: 'initial' }),
    ).resolves.toMatchObject({ success: true });
    await writeVerdict(projectDir, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'as-built-scoped-replay',
        status: 'applied',
        transition: { preserved: [], invalidated: ['architecture_review_as_built'], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      },
    });
    await expect(
      subject.run('architecture_review_as_built', { complexity_tier: 'M' }, { runId: 'caller-change' }),
    ).resolves.toMatchObject({ success: true });
    expect(scopedAssignments).toEqual([
      expect.objectContaining({
        gate: 'architecture_review_as_built',
        owner: { kind: 'feature' },
        scope: 'subset',
        reason: 'replay retained independent obligations',
      }),
    ]);
    const persisted = JSON.parse(
      await readFile(join(projectDir, '.pipeline', 'architecture-review-as-built.json'), 'utf8'),
    );
    expect(persisted).toMatchObject({
      attemptId: 'caller-change',
      assignment: { obligations: [{ key: 'reachability:src/first.ts' }, { key: 'reachability:src/second.ts' }] },
      verdict: { coverage: [{ key: 'reachability:src/first.ts' }, { key: 'reachability:src/second.ts' }] },
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('carries byte-identical engine projections across two unchanged dispatches', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-deterministic-dispatch-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const invoke = vi.fn(async (_options: InvokeOptions): Promise<InvokeResult> => ({
      success: true,
      output: 'ok',
      exitCode: 0,
      finalStructuredResult: approvedVerdict(),
    }));
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };
    const subject = runner(projectDir, 'claude', provider);

    await subject.run('architecture_review_as_built', { complexity_tier: 'M' });
    await subject.run('architecture_review_as_built', { complexity_tier: 'M' });

    expect(
      invoke.mock.calls.map(
        ([options]) => (options as InvokeOptions).prompt.match(/AS-BUILT INPUT PROJECTION[\s\S]*/)?.[0],
      ),
    ).toEqual([expect.any(String), expect.any(String)]);
    expect((invoke.mock.calls[0]?.[0] as InvokeOptions).prompt).toBe(
      (invoke.mock.calls[1]?.[0] as InvokeOptions).prompt,
    );
  });

  it.each([
    [
      'successful prose without structured output',
      { success: true, output: 'Verdict: APPROVED', exitCode: 0 },
      'structured-result-missing',
    ],
    [
      'Codex structured-result failure',
      { success: false, output: 'missing schema result', exitCode: 1, structuredResultFailure: 'missing' },
      'missing schema result',
    ],
  ] as const)('refuses %s without consulting prose', async (_name, result, expectedOutput) => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-structured-missing-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const invoke = vi.fn(async (): Promise<InvokeResult> => result);
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };

    await expect(
      runner(projectDir, 'claude', provider).run('architecture_review_as_built', { complexity_tier: 'M' }),
    ).resolves.toMatchObject({ success: false, output: expectedOutput });
  });

  it('preserves an exhausted model result instead of classifying it as a missing structured result', async () => {
    const projectDir = await mkdtemp(join(tmpdir(), 'as-built-model-unavailable-'));
    dirs.push(projectDir);
    buildProjection.mockResolvedValue({ ok: true, projection });
    const invoke = vi.fn(async (): Promise<InvokeResult> => ({
      success: false,
      output: 'The requested model is unavailable.',
      exitCode: 1,
      modelUnavailable: true,
    }));
    const provider: LLMProvider = {
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true },
      invoke,
    };

    await expect(
      runner(projectDir, 'claude', provider).run('architecture_review_as_built', { complexity_tier: 'M' }),
    ).resolves.toMatchObject({
      success: false,
      output: expect.stringContaining('All configured providers are unavailable'),
    });
  });
});
