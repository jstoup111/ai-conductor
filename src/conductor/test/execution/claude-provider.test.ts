import { dispatchGitGuard } from '../fixtures/dispatch-git-guard.js';

// Covers: task:2
// Covers: task:5
// Covers: task:7, task:8
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { access, readFile, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const { mockExeca, mockValidateSpawnPermit, mockEnforceFreshSessionOptions, mockEnsureGitGuardForDispatch } =
  vi.hoisted(() => ({
    mockExeca: vi.fn(),
    mockValidateSpawnPermit: vi.fn((permit, purpose) => permit?.(purpose) ?? { permitted: true as const }),
    mockEnforceFreshSessionOptions: vi.fn(),
    mockEnsureGitGuardForDispatch: vi.fn(),
  }));
vi.mock('execa', () => ({ execa: mockExeca }));
vi.mock('../../src/execution/spawn-permit.js', () => ({
  validateSpawnPermit: (...args: Parameters<typeof mockValidateSpawnPermit>) => mockValidateSpawnPermit(...args),
}));
vi.mock('../../src/execution/fresh-session.js', () => ({
  enforceFreshSessionOptions: (...args: Parameters<typeof mockEnforceFreshSessionOptions>) =>
    mockEnforceFreshSessionOptions(...args),
}));
vi.mock('../../src/engine/git-guard.js', () => ({
  ensureGitGuardForDispatch: (...args: Parameters<typeof mockEnsureGitGuardForDispatch>) =>
    mockEnsureGitGuardForDispatch(...args),
}));

vi.resetModules();

import { PassThrough } from 'node:stream';
const { ClaudeProvider, detectsSessionLimit, parseRateLimitWaitSeconds, resolveSystemPromptTempRoot } =
  await import('../../src/execution/claude-provider.js');
import { classifyMetering } from '../../src/engine/metering.js';
import { executeAuxiliaryProviderCandidates } from '../../src/engine/provider-execution.js';
import { ProviderRuntimeSet } from '../../src/engine/provider-runtime.js';
import { ProviderSessionScope } from '../../src/engine/provider-session.js';
import { CLAUDE_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import { ModelAvailability } from '../../src/engine/model-availability.js';
import { BUILD_REVIEW_RUBRIC_REGISTRY } from '../../src/engine/build-review-registry.js';
import type { ResolvedBuildReviewRubricPolicy } from '../../src/engine/resolved-config.js';
import type { InvokeOptions } from '../../src/execution/llm-provider.js';
import type { IntervalClock } from '../../src/execution/observed-interval.js';
import type { ClaudeProvider as ClaudeProviderInstance } from '../../src/execution/claude-provider.js';

/**
 * `execa`'s exported type is an intersection of several call-signature
 * overloads (template-tag, options-bind, `(file, args, options)`,
 * `(file, options)`). `Parameters<>`/`ReturnType<>` on such an intersection
 * collapse to the LAST overload, and the real `ResultPromise` return type
 * carries subprocess-only members (`.pipe`, etc.) that a plain mock never
 * implements. This codebase only ever calls execa in the 3-arg
 * `(file, args, options)` form and only ever awaits the plain result, so the
 * mock is re-typed to that actual call shape via `unknown` to bridge past
 * execa's overload-collapsing type limitation.
 */
const claudeRubricPolicy: ResolvedBuildReviewRubricPolicy = {
  enabled: true,
  max_projection_bytes: 1_048_576,
  llm_provider: 'claude',
  model: 'opus',
  effort: 'high',
  model_fallback_ladder: ['opus'],
  max_retries: 1,
  escalate: false,
  min_confidence: 0,
};

function claudeRuntime(provider: ClaudeProviderInstance): ProviderRuntimeSet {
  return new ProviderRuntimeSet([
    {
      key: 'claude',
      provider,
      lifecycleCapability: provider.lifecycleCapability,
      nativeSchemaCapability: provider.nativeSchemaCapability,
      policy: CLAUDE_MODEL_POLICY,
      builtIn: true,
      availability: new ModelAvailability(CLAUDE_MODEL_POLICY.modelFallbackLadder),
    },
  ]);
}

describe('ClaudeProvider', () => {
  let provider: ClaudeProviderInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    mockEnforceFreshSessionOptions.mockImplementation((options) => ({
      ...options,
      sessionId: '00000000-0000-4000-8000-000000000001',
      resume: false,
    }));
    mockEnsureGitGuardForDispatch.mockResolvedValue(null);
    provider = new ClaudeProvider(dispatchGitGuard, undefined, mockExeca as never);
  });

  const baseOptions: InvokeOptions = {
    prompt: 'Do the thing',
    sessionId: 'abc-123',
    resume: false,
  };

  it('keeps system-prompt files within the Vitest scope while nested discovery clears its run root', () => {
    expect(
      resolveSystemPromptTempRoot(
        {
          AI_CONDUCTOR_TEST_TMP_SCOPE: '/isolated/vitest-scope',
          TMPDIR: '/tmp',
        },
        () => '/tmp',
      ),
    ).toBe('/isolated/vitest-scope');
  });

  it.each([
    {
      name: 'non-zero streaming exit killed before its terminal result record',
      stdout: [
        JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 40, output_tokens: 9 } } }),
        JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 41, output_tokens: 3 } } }),
      ].join('\n'),
      exitCode: 137,
    },
    {
      name: 'unparseable streaming stdout',
      stdout: 'not a Claude stream-json envelope',
      exitCode: 0,
    },
    {
      name: 'streaming envelope without a terminal result record',
      stdout: JSON.stringify({ type: 'assistant', message: 'partial completion' }),
      exitCode: 0,
      expectedMessage: 'missing terminal result record',
    },
  ])('records no usage for $name', async ({ stdout, exitCode, expectedMessage }) => {
    mockExeca.mockResolvedValue({ stdout, stderr: '', exitCode, failed: exitCode !== 0 } as any);

    const result = await provider.invoke({ ...baseOptions, interactive: false });

    expect(result).toMatchObject({ success: false, exitCode });
    expect(result.tokenUsage).toBeUndefined();
    expect(classifyMetering(result.tokenUsage)).toBe('unmetered');
    if (expectedMessage) expect(result.output).toContain(expectedMessage);
  });

  it.each([
    {
      name: 'a non-zero exit',
      record: { type: 'result', subtype: 'success', is_error: true, result: 'partial completion' },
      exitCode: 1,
    },
    {
      name: 'an error terminal record without result text',
      record: { type: 'result', subtype: 'error_max_turns', is_error: true },
      exitCode: 1,
    },
  ])('records the terminal record usage and cost after $name', async ({ record, exitCode }) => {
    const stdout = [
      JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 999, output_tokens: 999 } } }),
      JSON.stringify({
        ...record,
        num_turns: 14,
        total_cost_usd: 3.25,
        usage: { input_tokens: 12, output_tokens: 7, cache_read_input_tokens: 400 },
      }),
    ].join('\n');
    mockExeca.mockResolvedValue({ stdout, stderr: '', exitCode, failed: true } as any);

    const result = await provider.invoke({ ...baseOptions, interactive: false });

    expect(result.success).toBe(false);
    // Only the terminal record counts: the mid-stream assistant usage is never added to it.
    expect(result.tokenUsage).toEqual({
      input: 12,
      output: 7,
      cacheRead: 400,
      costUsd: 3.25,
      costSource: 'provider',
      numTurns: 14,
    });
    expect(classifyMetering(result.tokenUsage)).toBe('fully-metered');
  });

  it('records the terminal record usage when a native-schema result is missing', async () => {
    const stdout = JSON.stringify({
      type: 'result',
      result: 'prose',
      total_cost_usd: 0.5,
      usage: { input_tokens: 3, output_tokens: 2 },
    });
    mockExeca.mockResolvedValue({ stdout, stderr: '', exitCode: 0, failed: false } as any);

    const result = await provider.invoke({ ...baseOptions, interactive: false, nativeSchema: { type: 'object' } });

    expect(result).toMatchObject({ success: false, structuredResultFailure: 'missing' });
    expect(result.tokenUsage).toMatchObject({ input: 3, output: 2, costUsd: 0.5 });
  });

  it('rejects malformed successful machine output when interactive is omitted', async () => {
    mockExeca.mockResolvedValue({
      stdout: 'not a Claude stream-json envelope',
      stderr: '',
      exitCode: 0,
      failed: false,
    } as any);

    const result = await provider.invoke(baseOptions);

    expect(result).toMatchObject({ success: false, exitCode: 0 });
    expect(result.tokenUsage).toBeUndefined();
    expect(classifyMetering(result.tokenUsage)).toBe('unmetered');
    expect(result.output).toContain('missing terminal result record');
  });

  describe('invoke', () => {
    it('fails before launch when a missing guard cannot be rewritten in its read-only directory', async () => {
      const guardPath = '/prepared/.pipeline/bin/git';
      mockEnsureGitGuardForDispatch.mockRejectedValue(new Error(`git guard repair failed: ${guardPath}`));

      const result = await provider.invoke({ ...baseOptions, cwd: '/prepared' });

      expect(mockEnsureGitGuardForDispatch).toHaveBeenCalledWith('/prepared');
      expect(result).toEqual({
        success: false,
        output: `git guard repair failed: ${guardPath}`,
        exitCode: 1,
        executionDisposition: 'not-started',
      });
      expect(mockExeca).not.toHaveBeenCalled();
    });

    it('marks an entry-aborted invocation as not started without spawning', async () => {
      const controller = new AbortController();
      controller.abort();

      const result = await provider.invoke({ ...baseOptions, abortSignal: controller.signal });

      expect(result).toMatchObject({
        success: false,
        executionDisposition: 'not-started',
      });
      expect(mockEnsureGitGuardForDispatch).not.toHaveBeenCalled();
      expect(mockExeca).not.toHaveBeenCalled();
    });

    it('declares synchronous spawn-permit lifecycle capability', () => {
      expect(provider.lifecycleCapability).toEqual({ synchronousSpawnPermit: true });
    });

    describe('native output schema', () => {
      const schema = {
        type: 'object',
        properties: { version: { const: 1 }, relationships: { type: 'array' } },
        required: ['version', 'relationships'],
        additionalProperties: false,
      };

      it('passes the engine schema to Claude and extracts only the parsed terminal result', async () => {
        const constrainedResult = { version: 1, relationships: [] };
        mockExeca.mockResolvedValue({
          stdout: [
            JSON.stringify({
              type: 'assistant',
              message: {
                content: [{ type: 'tool_use', name: 'inspect', input: { structured_output: { forged: true } } }],
              },
            }),
            JSON.stringify({
              type: 'result',
              result: 'Reconciliation complete.',
              structured_output: JSON.stringify(constrainedResult),
              usage: { input_tokens: 12, output_tokens: 7 },
            }),
          ].join('\n'),
          stderr: '',
          exitCode: 0,
          failed: false,
        } as any);

        const result = await provider.invoke({ ...baseOptions, nativeSchema: schema });

        const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
        const schemaIndex = args.indexOf('--json-schema');
        expect(schemaIndex).toBeGreaterThanOrEqual(0);
        expect(JSON.parse(args[schemaIndex + 1]!)).toEqual(schema);
        expect(result).toMatchObject({
          success: true,
          output: 'Reconciliation complete.',
          finalStructuredResult: constrainedResult,
        });
      });

      it('keeps a well-formed verdict a success when its prose quotes limit notices mid-text (#3545)', async () => {
        const verdict = { version: 1, relationships: [] };
        const quotedEvidence = [
          'Story 2.3 is FIXABLE.',
          "The test replays errorStream('429: Monthly usage limit reached') and asserts usageExhausted:true.",
          'The incident report quotes "You\'ve hit your monthly spend limit. /model to switch models." verbatim.',
        ].join('\n');
        mockExeca.mockResolvedValue({
          stdout: JSON.stringify({
            type: 'result',
            result: quotedEvidence,
            structured_output: JSON.stringify(verdict),
          }),
          stderr: '',
          exitCode: 0,
          failed: false,
        } as any);

        const result = await provider.invoke({ ...baseOptions, nativeSchema: schema });

        expect(result.success).toBe(true);
        expect(result.rateLimited).toBeUndefined();
        expect(result.modelUnavailable).toBeUndefined();
        expect(result.waitSeconds).toBeUndefined();
        expect(result.finalStructuredResult).toEqual(verdict);
      });

      it('still classifies a genuine limit notice opening the terminal result as rateLimited (#3545)', async () => {
        mockExeca.mockResolvedValue({
          stdout: JSON.stringify({
            type: 'result',
            result: "You've hit your session limit · resets 3:20pm (America/New_York)",
          }),
          stderr: '',
          exitCode: 0,
          failed: false,
        } as any);

        const result = await provider.invoke(baseOptions);

        expect(result.rateLimited).toBe(true);
        expect(result.success).toBe(false);
        expect(result.waitSeconds).toBeDefined();
      });

      it('still classifies a genuine limit notice on a stderr line as rateLimited (#3545)', async () => {
        mockExeca.mockResolvedValue({
          stdout: JSON.stringify({ type: 'result', result: 'Partial answer.' }),
          stderr: "warning: retrying request\nYou've hit your session limit · resets 3:20pm (America/New_York)",
          exitCode: 0,
          failed: false,
        } as any);

        const result = await provider.invoke(baseOptions);

        expect(result.rateLimited).toBe(true);
        expect(result.success).toBe(false);
        expect(result.waitSeconds).toBeDefined();
      });

      it('passes the security descriptor schema through provider execution to Claude argv', async () => {
        const nativeSchema = BUILD_REVIEW_RUBRIC_REGISTRY.security.contract.output.jsonSchema;
        mockExeca.mockResolvedValue({
          stdout: JSON.stringify({
            type: 'result',
            result: 'Security judgement complete.',
            structured_output: JSON.stringify({ findings: [] }),
          }),
          stderr: '',
          exitCode: 0,
          failed: false,
        } as any);

        const result = await executeAuxiliaryProviderCandidates({
          step: 'build_review',
          memberId: 'security',
          policy: claudeRubricPolicy,
          runtimes: claudeRuntime(provider),
          sessions: new ProviderSessionScope(vi.fn()),
          options: { prompt: 'Judge the security rubric.', nativeSchema },
        });

        const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
        const schemaIndex = args.indexOf('--json-schema');
        expect(schemaIndex).toBeGreaterThanOrEqual(0);
        expect(JSON.parse(args[schemaIndex + 1]!)).toEqual(nativeSchema);
        expect(result).toMatchObject({
          success: true,
          output: 'Security judgement complete.',
          finalStructuredResult: { findings: [] },
        });
      });

      it.each([
        {
          name: 'has no terminal result envelope',
          stdout: JSON.stringify({
            type: 'assistant',
            message: {
              content: [{ type: 'tool_use', name: 'inspect', input: { structured_output: { forged: true } } }],
            },
          }),
          expected: 'missing terminal result record',
          structuredResultFailure: undefined,
        },
        {
          name: 'is absent from the terminal result envelope',
          stdout: JSON.stringify({ type: 'result', result: 'Reconciliation complete.' }),
          expected: 'missing its structured result',
          structuredResultFailure: 'missing',
        },
        {
          name: 'is malformed JSON in the terminal result envelope',
          stdout: JSON.stringify({
            type: 'result',
            result: 'Reconciliation complete.',
            structured_output: '{not valid JSON',
          }),
          expected: 'malformed structured result',
          structuredResultFailure: 'malformed',
        },
      ])('fails closed when the structured result $name', async ({ stdout, expected, structuredResultFailure }) => {
        mockExeca.mockResolvedValue({ stdout, stderr: '', exitCode: 0, failed: false } as any);

        const result = await provider.invoke({ ...baseOptions, nativeSchema: schema });

        expect(result).toMatchObject({ success: false, exitCode: 0 });
        expect(result.structuredResultFailure).toBe(structuredResultFailure);
        expect(result.output).toContain(expected);
        expect(result.finalStructuredResult).toBeUndefined();
      });

      it('does not expose a terminal structured value from a failed provider invocation', async () => {
        mockExeca.mockResolvedValue({
          stdout: JSON.stringify({
            type: 'result',
            result: 'Provider failed after a partial response.',
            structured_output: JSON.stringify({ version: 1, relationships: [] }),
          }),
          stderr: 'service unavailable',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke({ ...baseOptions, nativeSchema: schema });

        expect(result).toMatchObject({ success: false, exitCode: 1 });
        expect(result.output).toContain('service unavailable');
        expect(result.finalStructuredResult).toBeUndefined();
      });

      it('fails with a named unsupported-capability result instead of silently using a REPL', async () => {
        const result = await provider.invoke({
          ...baseOptions,
          interactive: true,
          nativeSchema: schema,
        });

        expect(result).toMatchObject({
          success: false,
          nativeSchemaUnsupported: true,
          executionDisposition: 'not-started',
        });
        expect(result.output).toContain('unsupported for interactive Claude invocation');
        expect(mockExeca).not.toHaveBeenCalled();
      });

      it('leaves a spawned non-zero subprocess failure without an execution disposition', async () => {
        mockExeca.mockResolvedValue({
          stdout: JSON.stringify({ type: 'result', is_error: true, result: 'provider failure' }),
          stderr: '',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke({ ...baseOptions, nativeSchema: schema });

        expect(mockExeca).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ success: false, exitCode: 1 });
        expect(result.executionDisposition).toBeUndefined();
      });

      it('keeps a no-schema invocation on its existing argument and result path', async () => {
        mockExeca.mockResolvedValue({
          stdout: JSON.stringify({
            type: 'result',
            result: 'Normal invocation complete.',
            usage: { input_tokens: 12, output_tokens: 7 },
          }),
          stderr: '',
          exitCode: 0,
          failed: false,
        } as any);

        const result = await provider.invoke(baseOptions);

        const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
        expect(args).not.toContain('--json-schema');
        expect(result).toMatchObject({
          success: true,
          output: 'Normal invocation complete.',
          tokenUsage: { input: 12, output: 7 },
        });
        expect(result.finalStructuredResult).toBeUndefined();
      });
    });

    it('delivers an over-argv-limit system prompt through a temp file it removes after exit', async () => {
      const systemPrompt = `RETRY: ${'x'.repeat(200 * 1024)}`;
      let delivered: string | undefined;
      let promptPath: string | undefined;
      mockExeca.mockImplementation(async (_file: string, args: string[]) => {
        const flag = args.indexOf('--append-system-prompt-file');
        promptPath = args[flag + 1];
        delivered = await readFile(promptPath!, 'utf8');
        return { stdout: '', stderr: '', exitCode: 0, failed: false } as any;
      });

      const testTmpRoot = process.env.AI_CONDUCTOR_TEST_TMP_ROOT;
      await provider.invoke({ ...baseOptions, interactive: false, systemPrompt });

      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).not.toContain('--append-system-prompt');
      expect(args.every((arg) => Buffer.byteLength(arg) < 128 * 1024)).toBe(true);
      expect(delivered).toBe(systemPrompt);
      expect(testTmpRoot).toBeDefined();
      expect(dirname(dirname(promptPath!))).toBe(testTmpRoot);
      await expect(access(promptPath!)).rejects.toThrow();
    });

    it('removes a system-prompt file when serializing the native schema throws', async () => {
      const testTmpRoot = process.env.AI_CONDUCTOR_TEST_TMP_ROOT!;
      const schema: { self?: unknown } = {};
      schema.self = schema;

      await expect(
        provider.invoke({
          ...baseOptions,
          interactive: false,
          systemPrompt: 'Keep this private.',
          nativeSchema: schema,
        }),
      ).rejects.toThrow(/circular structure/i);

      expect(
        (await readdir(testTmpRoot)).filter((entry) => entry.startsWith('ai-conductor-claude-system-prompt-')),
      ).toEqual([]);
      expect(mockExeca).not.toHaveBeenCalled();
    });

    it('selects the stream-json envelope for a non-REPL dispatch', async () => {
      mockExeca.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0, failed: false } as any);

      await provider.invoke({ ...baseOptions, interactive: false });

      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).toEqual(expect.arrayContaining(['--print', '--output-format', 'stream-json', '--verbose']));
    });

    it('uses the self-host executable, arguments, and environment for a non-REPL streaming dispatch', async () => {
      mockExeca.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0, failed: false } as any);

      await provider.invoke({
        ...baseOptions,
        interactive: false,
        selfHost: {
          executable: '/isolated/bin/claude',
          args: ['--setting-sources', 'project'],
          env: {
            CLAUDE_CONFIG_DIR: '/isolated/claude-home',
            SELF_HOST_CLAUDE_TEST: 'forwarded',
          },
          teardown: async () => {},
        },
      });

      expect(mockExeca).toHaveBeenCalledWith(
        '/isolated/bin/claude',
        expect.arrayContaining([
          '--setting-sources',
          'project',
          '--print',
          '--output-format',
          'stream-json',
          '--verbose',
        ]),
        expect.objectContaining({
          env: expect.objectContaining({
            CLAUDE_CONFIG_DIR: '/isolated/claude-home',
            SELF_HOST_CLAUDE_TEST: 'forwarded',
          }),
        }),
      );
    });

    it('leaves a REPL dispatch without machine-envelope flags', async () => {
      mockExeca.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0, failed: false } as any);

      await provider.invoke({ ...baseOptions, interactive: true });

      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).not.toContain('--output-format');
      expect(args).not.toContain('stream-json');
      expect(args).not.toContain('--verbose');
    });

    it.each([
      ['non-REPL', (options: InvokeOptions) => provider.invoke({ ...options, interactive: false })],
      ['REPL', (options: InvokeOptions) => provider.invoke({ ...options, interactive: true })],
    ])('forces a fresh, non-resumed Claude session exactly once for a %s dispatch', async (_mode, dispatch) => {
      mockExeca.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0, failed: false } as any);

      await dispatch({ ...baseOptions, resume: true });

      expect(mockEnforceFreshSessionOptions).toHaveBeenCalledTimes(1);
      expect(mockEnforceFreshSessionOptions).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'abc-123', resume: true }),
        'claude',
      );
      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).toEqual(expect.arrayContaining(['--session-id', '00000000-0000-4000-8000-000000000001']));
      expect(args).not.toContain('abc-123');
      expect(args).not.toContain('--resume');
    });

    it('delegates REPL dispatch through the shared invocation process seam', async () => {
      const subprocessFactory = vi.fn(
        () => Promise.resolve({ stdout: 'Done.', stderr: '', exitCode: 0, failed: false }) as any,
      );
      provider = new ClaudeProvider(dispatchGitGuard, undefined, subprocessFactory);
      const invoke = vi.spyOn(provider, 'invoke');

      await provider.invoke(baseOptions);
      await provider.invoke({ ...baseOptions, interactive: true });

      expect(invoke).toHaveBeenCalledTimes(2);
      expect(subprocessFactory).toHaveBeenCalledTimes(2);
    });

    it('preserves an autonomous step envelope output and usage on the unified dispatch', async () => {
      mockExeca.mockResolvedValue({
        stdout: JSON.stringify({
          type: 'result',
          result: 'Autonomous task completed.',
          usage: { input_tokens: 12, output_tokens: 7 },
          total_cost_usd: 0.0042,
        }),
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: false });

      expect(result).toMatchObject({
        success: true,
        output: 'Autonomous task completed.',
        tokenUsage: {
          input: 12,
          output: 7,
          costUsd: 0.0042,
          costSource: 'provider',
        },
      });
    });

    it('reports the spawned process id as an observation', async () => {
      const onSpawn = vi.fn();
      mockExeca.mockResolvedValue({ stdout: 'Done.', stderr: '', exitCode: 0, failed: false } as any);

      await provider.invoke({ ...baseOptions, onSpawn });

      expect(onSpawn.mock.calls).toEqual([[undefined]]);
    });

    it('delivers nonzero NDJSON token observations to a non-REPL stream consumer', async () => {
      const stdout = new PassThrough();
      let resolveProcess: (result: { stdout: string; stderr: string; exitCode: number }) => void;
      let resolveStarted: () => void;
      const started = new Promise<void>((resolve) => {
        resolveStarted = resolve;
      });
      const process = Object.assign(
        new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve) => {
          resolveProcess = resolve;
        }),
        { stdout, kill: vi.fn() },
      );
      provider = new ClaudeProvider(dispatchGitGuard, undefined, () => {
        resolveStarted!();
        return process as any;
      });
      const onProviderStream = vi.fn();
      const streamRecord = JSON.stringify({
        type: 'assistant',
        message: { usage: { input_tokens: 17, output_tokens: 7 } },
      });
      const terminalRecord = JSON.stringify({
        type: 'result',
        result: 'Done!',
        usage: { input_tokens: 17, output_tokens: 7 },
      });

      const invocation = provider.invoke({
        ...baseOptions,
        streamConsumer: { onProviderStream, close: vi.fn() },
      });
      await started;
      stdout.write(`${streamRecord}\n`);
      resolveProcess!({ stdout: `${streamRecord}\n${terminalRecord}`, stderr: '', exitCode: 0 });

      await expect(invocation).resolves.toMatchObject({
        success: true,
        output: 'Done!',
        tokenUsage: { input: 17, output: 7 },
      });
      expect(onProviderStream).toHaveBeenCalledWith(
        expect.objectContaining({
          uncachedInputTokens: 17,
          outputTokens: 7,
        }),
      );
    });

    it('does not turn partial stream observations from a signal-killed dispatch into usage', async () => {
      const stdout = new PassThrough();
      let resolveProcess: (result: { stdout: string; stderr: string; exitCode?: number; signal: string }) => void;
      let resolveStarted: () => void;
      const started = new Promise<void>((resolve) => {
        resolveStarted = resolve;
      });
      const process = Object.assign(
        new Promise<{ stdout: string; stderr: string; exitCode?: number; signal: string }>((resolve) => {
          resolveProcess = resolve;
        }),
        { stdout, kill: vi.fn() },
      );
      provider = new ClaudeProvider(dispatchGitGuard, undefined, () => {
        resolveStarted!();
        return process as any;
      });
      const onProviderStream = vi.fn();
      const streamRecords = [
        JSON.stringify({
          type: 'assistant',
          message: { usage: { input_tokens: 17, output_tokens: 7 } },
        }),
        JSON.stringify({
          type: 'assistant',
          message: { usage: { input_tokens: 29, output_tokens: 13 } },
        }),
      ];

      const invocation = provider.invoke({
        ...baseOptions,
        interactive: false,
        streamConsumer: { onProviderStream, close: vi.fn() },
      });
      await started;
      stdout.write(`${streamRecords.join('\n')}\n`);
      resolveProcess!({
        stdout: streamRecords.join('\n'),
        stderr: '',
        signal: 'SIGTERM',
      });

      const result = await invocation;

      expect(onProviderStream).toHaveBeenLastCalledWith(
        expect.objectContaining({
          uncachedInputTokens: 46,
          outputTokens: 20,
        }),
      );
      expect(result).toMatchObject({ success: false, exitCode: 1 });
      expect(result.tokenUsage).toBeUndefined();
      expect(classifyMetering(result.tokenUsage)).toBe('unmetered');
    });

    it('contains a throwing stream consumer without aborting a successful non-REPL dispatch', async () => {
      const stdout = new PassThrough();
      let resolveProcess: (result: { stdout: string; stderr: string; exitCode: number }) => void;
      let resolveStarted: () => void;
      const started = new Promise<void>((resolve) => {
        resolveStarted = resolve;
      });
      const kill = vi.fn();
      const process = Object.assign(
        new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve) => {
          resolveProcess = resolve;
        }),
        { stdout, kill },
      );
      provider = new ClaudeProvider(dispatchGitGuard, undefined, () => {
        resolveStarted!();
        return process as any;
      });
      const onProviderStream = vi.fn(() => {
        throw new Error('consumer failed');
      });
      const streamRecords = [
        JSON.stringify({
          type: 'assistant',
          message: { usage: { input_tokens: 17, output_tokens: 7 } },
        }),
        JSON.stringify({
          type: 'assistant',
          message: { usage: { input_tokens: 23, output_tokens: 11 } },
        }),
      ];
      const terminalRecord = JSON.stringify({
        type: 'result',
        result: 'Done!',
        usage: { input_tokens: 23, output_tokens: 11 },
      });

      const invocation = provider.invoke({
        ...baseOptions,
        streamConsumer: { onProviderStream, close: vi.fn() },
      });
      await started;
      stdout.write(`${streamRecords.join('\n')}\n`);
      resolveProcess!({
        stdout: `${streamRecords.join('\n')}\n${terminalRecord}`,
        stderr: '',
        exitCode: 0,
      });

      await expect(invocation).resolves.toMatchObject({
        success: true,
        output: 'Done!',
        tokenUsage: { input: 23, output: 11 },
      });
      expect(onProviderStream).toHaveBeenCalledTimes(2);
      expect(kill).not.toHaveBeenCalled();
    });

    it('keeps a non-REPL dispatch without a stream consumer buffered', async () => {
      const streamRecord = JSON.stringify({
        type: 'assistant',
        message: { usage: { input_tokens: 17, output_tokens: 7 } },
      });
      const terminalRecord = JSON.stringify({
        type: 'result',
        result: 'Done!',
        usage: { input_tokens: 17, output_tokens: 7 },
      });
      mockExeca.mockResolvedValue({
        stdout: `${streamRecord}\n${terminalRecord}`,
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      await expect(provider.invoke(baseOptions)).resolves.toMatchObject({
        success: true,
        output: 'Done!',
        tokenUsage: { input: 17, output: 7 },
      });
    });

    it('launches wrapped self-host invocations through bwrap with the Claude command after the bind set', async () => {
      const bindSet = ['--dev-bind', '/', '/', '--ro-bind', '/live-checkout', '/live-checkout'];
      mockExeca.mockResolvedValue({ stdout: 'Done.', stderr: '', exitCode: 0, failed: false } as any);

      await provider.invoke({
        ...baseOptions,
        selfHost: {
          executable: 'bwrap',
          env: { CLAUDE_CONFIG_DIR: '/isolated/claude-home' },
          args: [...bindSet, '--', 'claude'],
          teardown: async () => {},
        },
      });

      expect(mockExeca.mock.calls[0].slice(0, 2)).toEqual([
        'bwrap',
        [
          ...bindSet,
          '--',
          'claude',
          '--session-id',
          expect.any(String),
          '--print',
          '--output-format',
          'stream-json',
          '--verbose',
        ],
      ]);
    });

    it('overlays the dispatch environment on the spawned session', async () => {
      mockExeca.mockResolvedValue({ stdout: 'Done.', stderr: '', exitCode: 0, failed: false } as any);
      await provider.invoke({ ...baseOptions, env: { GIT_CONFIG_VALUE_0: '/helpers/hooks' } });
      const [, , options] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(options.env.GIT_CONFIG_VALUE_0).toBe('/helpers/hooks');
    });

    it('checks a current permit immediately before the injected subprocess factory', async () => {
      const callOrder: string[] = [];
      const subprocessFactory = vi.fn(() => {
        callOrder.push('subprocess factory');
        return Promise.resolve({ stdout: 'ok', exitCode: 0, failed: false }) as any;
      });
      const spawnPermit = vi.fn(() => {
        callOrder.push('spawn permit');
        return { permitted: true as const };
      });
      provider = new ClaudeProvider(dispatchGitGuard, undefined, subprocessFactory);

      await provider.invoke({ ...baseOptions, spawnPermit });

      expect(callOrder).toEqual(['spawn permit', 'subprocess factory']);
      expect(mockValidateSpawnPermit).toHaveBeenCalledWith(spawnPermit);
    });

    it('fails closed without creating a child when its permit is revoked', async () => {
      const subprocessFactory = vi.fn(() => Promise.resolve({ stdout: 'ok', exitCode: 0, failed: false }) as any);
      provider = new ClaudeProvider(dispatchGitGuard, undefined, subprocessFactory);

      await expect(
        provider.invoke({
          ...baseOptions,
          spawnPermit: () => ({ permitted: false, reason: 'revoked' }),
        }),
      ).rejects.toThrow('Claude process spawn denied: revoked');

      expect(subprocessFactory).not.toHaveBeenCalled();
    });

    it('returns the successful subprocess interval without changing output or provider usage', async () => {
      const readings = [1_000, 1_025, 2_000, 2_025];
      const clock: IntervalClock = {
        nowMs: () =>
          readings.shift() ??
          (() => {
            throw new Error('scripted clock exhausted');
          })(),
      };
      provider = new ClaudeProvider(dispatchGitGuard, clock, mockExeca as never);
      const terminalResult = {
        type: 'result',
        result: 'Done!',
        total_cost_usd: 0.0042,
        num_turns: 3,
        usage: { input_tokens: 12, output_tokens: 7 },
        duration_ms: 20,
      };
      mockExeca
        .mockResolvedValueOnce({
          stdout: [
            JSON.stringify({ type: 'system', subtype: 'init' }),
            JSON.stringify({
              type: 'result',
              result: 'stale result',
              usage: { input_tokens: 1, output_tokens: 1 },
            }),
            JSON.stringify({
              type: 'assistant',
              message: { content: [{ type: 'text', text: 'intermediate activity' }] },
            }),
            JSON.stringify(terminalResult),
          ].join('\n'),
          stderr: '',
          exitCode: 0,
          failed: false,
        } as any)
        .mockResolvedValueOnce({
          stdout: JSON.stringify(terminalResult),
          stderr: '',
          exitCode: 0,
          failed: false,
        } as any);

      const streamResult = await provider.invoke(baseOptions);
      const singleJsonResult = await provider.invoke(baseOptions);

      expect(streamResult).toMatchObject({
        success: true,
        output: 'Done!',
        exitCode: 0,
        tokenUsage: { input: 12, output: 7, costUsd: 0.0042, numTurns: 3, durationMs: 20 },
        observedIntervals: [{ startedAtMs: 1_000, durationMs: 25 }],
      });
      expect(streamResult).toEqual({
        ...singleJsonResult,
        observedIntervals: streamResult.observedIntervals,
      });
    });

    it('returns the interactive subprocess interval without changing completion classification', async () => {
      const readings = [2_000, 2_040];
      const clock: IntervalClock = {
        nowMs: () =>
          readings.shift() ??
          (() => {
            throw new Error('scripted clock exhausted');
          })(),
      };
      provider = new ClaudeProvider(dispatchGitGuard, clock, mockExeca as never);
      mockExeca.mockResolvedValue({
        stdout: 'interactive session failed',
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke({
        ...baseOptions,
        interactive: true,
      });

      expect(result).toEqual({
        success: false,
        output: 'interactive session failed',
        exitCode: 1,
        exitFacts: { exitCode: 1, stdoutBytes: 26, stderrBytes: 0 },
        authFailure: undefined,
        rateLimited: undefined,
        modelUnavailable: undefined,
        tokenUsage: undefined,
        waitSeconds: undefined,
        deadline: undefined,
        observedIntervals: [{ startedAtMs: 2_000, durationMs: 40 }],
        gitGuardInstalled: false,
      });
    });

    it('classifies only non-REPL dispatches from the machine envelope', async () => {
      const envelope = JSON.stringify({
        type: 'result',
        result: 'Done!',
        usage: { input_tokens: 12, output_tokens: 7 },
      });
      mockExeca.mockResolvedValue({
        stdout: envelope,
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const nonRepl = await provider.invoke({ ...baseOptions, interactive: false });
      const repl = await provider.invoke({ ...baseOptions, interactive: true });

      expect(nonRepl.tokenUsage).toMatchObject({ input: 12, output: 7 });
      expect(repl.tokenUsage).toBeUndefined();
    });

    it('returns the unsuccessful subprocess interval and the terminal record usage without changing output', async () => {
      const readings = [3_000, 3_055];
      const clock: IntervalClock = {
        nowMs: () =>
          readings.shift() ??
          (() => {
            throw new Error('scripted clock exhausted');
          })(),
      };
      provider = new ClaudeProvider(dispatchGitGuard, clock, mockExeca as never);
      mockExeca.mockResolvedValue({
        stdout: JSON.stringify({
          type: 'result',
          result: 'Failed output',
          usage: { input_tokens: 17, output_tokens: 4 },
          duration_ms: 45,
        }),
        stderr: 'Invalid API key',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);

      expect(result).toMatchObject({
        success: false,
        output: 'Failed output\nInvalid API key',
        exitCode: 1,
        authFailure: true,
        rateLimited: undefined,
        modelUnavailable: undefined,
        tokenUsage: { input: 17, output: 4, durationMs: 45 },
        waitSeconds: undefined,
        deadline: undefined,
        observedIntervals: [{ startedAtMs: 3_000, durationMs: 55 }],
      });
    });

    it('routes interactive subprocess diagnostics through the supplied feature logger', async () => {
      const featureLog = vi.fn();
      mockExeca.mockResolvedValue({
        stdout: 'subprocess stdout diagnostic',
        stderr: 'subprocess stderr diagnostic',
        exitCode: 1,
        failed: true,
      } as any);

      await provider.invoke({ ...baseOptions, diagnosticLog: featureLog });

      expect(featureLog).toHaveBeenCalledWith('subprocess stdout diagnostic');
      expect(featureLog).toHaveBeenCalledWith('subprocess stderr diagnostic');
    });

    it('records and logs exit facts for an unclassified nonzero empty subprocess failure', async () => {
      const diagnosticLog = vi.fn();
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke({ ...baseOptions, diagnosticLog });

      expect((result as { exitFacts?: unknown }).exitFacts).toEqual({
        exitCode: 1,
        stdoutBytes: 0,
        stderrBytes: 0,
      });
      expect(diagnosticLog.mock.calls).toEqual([
        ['claude subprocess exited without a classifiable result: exitCode=1 stdoutBytes=0 stderrBytes=0'],
      ]);
    });

    it('records a SIGKILL without inventing an exit code for an unclassified empty subprocess failure', async () => {
      const diagnosticLog = vi.fn();
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: 'SIGKILL',
        failed: true,
      } as any);

      const result = await provider.invoke({ ...baseOptions, diagnosticLog });

      expect((result as { exitFacts?: unknown }).exitFacts).toEqual({
        signal: 'SIGKILL',
        stdoutBytes: 0,
        stderrBytes: 0,
      });
      expect(diagnosticLog).toHaveBeenCalledWith(
        'claude subprocess exited without a classifiable result: signal=SIGKILL stdoutBytes=0 stderrBytes=0',
      );
    });

    it('normalizes an unknown signal without leaking it to the diagnostic log', async () => {
      const diagnosticLog = vi.fn();
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: 'SIGUSR1',
        failed: true,
      } as any);

      const result = await provider.invoke({ ...baseOptions, diagnosticLog });

      expect((result as { exitFacts?: unknown }).exitFacts).toEqual({
        signal: 'UNKNOWN',
        stdoutBytes: 0,
        stderrBytes: 0,
      });
      expect(diagnosticLog.mock.calls.flat().join('\n')).not.toContain('SIGUSR1');
    });

    it.each([
      {
        name: 'missing binary',
        stdout: '',
        stderr: '',
        exitCode: 127,
        expected: {
          success: false,
          output: "LLM provider 'claude' not found. Install it or check your PATH.",
          exitCode: 127,
          providerUnavailable: true,
          providerUnavailableScope: 'run',
          providerUnavailableReason: "LLM provider 'claude' not found. Install it or check your PATH.",
          observedIntervals: [{ startedAtMs: 1_000, durationMs: 50 }],
          gitGuardInstalled: false,
        },
      },
      {
        name: 'authentication failure',
        stdout: 'Not logged in',
        stderr: '',
        exitCode: 1,
        expected: {
          success: false,
          output: 'Not logged in',
          exitCode: 1,
          authFailure: true,
          rateLimited: undefined,
          modelUnavailable: undefined,
          commandUnresolved: undefined,
          commandUnresolvedName: undefined,
          tokenUsage: undefined,
          waitSeconds: undefined,
          deadline: undefined,
          observedIntervals: [{ startedAtMs: 1_000, durationMs: 50 }],
          gitGuardInstalled: false,
        },
      },
      {
        name: 'rate limit',
        stdout: 'rate limit exceeded',
        stderr: '',
        exitCode: 1,
        expected: {
          success: false,
          output: 'rate limit exceeded',
          exitCode: 1,
          authFailure: undefined,
          rateLimited: true,
          modelUnavailable: undefined,
          commandUnresolved: undefined,
          commandUnresolvedName: undefined,
          tokenUsage: undefined,
          waitSeconds: 300,
          deadline: undefined,
          observedIntervals: [{ startedAtMs: 1_000, durationMs: 50 }],
          gitGuardInstalled: false,
        },
      },
      {
        name: 'model unavailable',
        stdout: 'model not found',
        stderr: '',
        exitCode: 1,
        expected: {
          success: false,
          output: 'model not found',
          exitCode: 1,
          authFailure: undefined,
          rateLimited: undefined,
          modelUnavailable: true,
          commandUnresolved: undefined,
          commandUnresolvedName: undefined,
          tokenUsage: undefined,
          waitSeconds: undefined,
          deadline: undefined,
          observedIntervals: [{ startedAtMs: 1_000, durationMs: 50 }],
          gitGuardInstalled: false,
        },
      },
    ])('does not add exit facts or an exit diagnostic to a classified $name', async (fixture) => {
      const diagnosticLog = vi.fn();
      const readings = [1_000, 1_050];
      provider = new ClaudeProvider(
        dispatchGitGuard,
        {
          nowMs: () =>
            readings.shift() ??
            (() => {
              throw new Error('scripted clock exhausted');
            })(),
        },
        mockExeca as never,
      );
      mockExeca.mockResolvedValue({
        stdout: fixture.stdout,
        stderr: fixture.stderr,
        exitCode: fixture.exitCode,
        failed: true,
      } as any);

      const result = await provider.invoke({ ...baseOptions, diagnosticLog, interactive: true });

      expect(result).toEqual(fixture.expected);
      expect(result).not.toHaveProperty('exitFacts');
      expect(diagnosticLog.mock.calls.flat().join('\n')).not.toContain(
        'claude subprocess exited without a classifiable result',
      );
    });

    it('does not add exit facts or an exit diagnostic to a successful exit-zero dispatch', async () => {
      const diagnosticLog = vi.fn();
      mockExeca.mockResolvedValue({
        stdout: 'Done!',
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, diagnosticLog, interactive: true });

      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty('exitFacts');
      expect(diagnosticLog.mock.calls.flat().join('\n')).not.toContain(
        'claude subprocess exited without a classifiable result',
      );
    });

    it('logs a readable summary instead of the raw --output-format json envelope', async () => {
      const featureLog = vi.fn();
      mockExeca.mockResolvedValue({
        stdout: JSON.stringify({
          is_error: false,
          duration_ms: 486_825,
          num_turns: 54,
          session_id: '82306471-0000-0000-0000-000000000000',
          total_cost_usd: 4.956137999999998,
          usage: { input_tokens: 12_345, output_tokens: 4_100 },
          result: 'RED acceptance specs written, executed, and committed.',
        }),
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      await provider.invoke({ ...baseOptions, diagnosticLog: featureLog });

      const logged = featureLog.mock.calls.map(([line]) => line as string).join('\n');
      expect(logged).toContain('claude: done — 54 turns, 8m7s, $4.96');
      expect(logged).toContain('RED acceptance specs written, executed, and committed.');
      expect(logged).not.toContain('session_id');
    });

    it('remains independent of Codex-only isolated-home state', async () => {
      const priorHome = process.env.CODEX_HOME;
      process.env.CODEX_HOME = '/missing/codex-home';
      mockExeca.mockResolvedValue({ stdout: 'ok', exitCode: 0, failed: false } as any);
      try {
        await provider.invoke({ ...baseOptions, dangerouslySkipPermissions: true });
        const [command, , options] = mockExeca.mock.calls[0] as [string, string[], any];
        expect(command).toBe('claude');
        // Claude adds no Codex-specific overlay of its own: the child env is
        // the inherited parent env (which may carry CODEX_HOME) plus the
        // daemon-session marker, with tmux's implicit target variables masked.
        expect(options.env).toEqual({
          ...process.env,
          CONDUCT_DAEMON_SESSION: '1',
          CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
          TMUX: undefined,
          TMUX_PANE: undefined,
        });
      } finally {
        if (priorHome === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = priorHome;
      }
    });

    it('runs when Codex is absent from PATH and no Codex environment is configured', async () => {
      const priorPath = process.env.PATH;
      const priorCodex = process.env.CODEX_HOME;
      process.env.PATH = '/claude-only';
      delete process.env.CODEX_HOME;
      mockExeca.mockResolvedValue({ stdout: 'ok', exitCode: 0, failed: false } as any);
      try {
        await provider.invoke({ ...baseOptions, dangerouslySkipPermissions: true });
        expect(mockExeca.mock.calls[0]?.[0]).toBe('claude');
      } finally {
        if (priorPath === undefined) delete process.env.PATH;
        else process.env.PATH = priorPath;
        if (priorCodex === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = priorCodex;
      }
    });

    it('builds correct args for first call (not resume)', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'ok',
        exitCode: 0,
        failed: false,
      } as any);

      await provider.invoke({ ...baseOptions, resume: false, dangerouslySkipPermissions: true });

      expect(mockExeca).toHaveBeenCalledOnce();
      const [cmd, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(cmd).toBe('claude');
      const sessionIndex = args.indexOf('--session-id');
      expect(sessionIndex).toBeGreaterThanOrEqual(0);
      // Boundary enforcement mints a fresh session id; the caller-supplied id
      // never reaches the CLI (session reuse was removed by design).
      expect(args[sessionIndex + 1]).not.toBe('abc-123');
      expect(args[sessionIndex + 1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(args).not.toContain('--resume');
    });

    it('delivers the prompt on stdin (execa input), never as a `-p <prompt>` argv', async () => {
      // A single argv string is capped at MAX_ARG_STRLEN (128 KiB on Linux);
      // passing a large prompt as `-p <prompt>` makes exec() fail with E2BIG
      // before claude starts. The prompt must go on stdin instead.
      mockExeca.mockResolvedValue({ stdout: 'ok', exitCode: 0, failed: false } as any);

      await provider.invoke({ ...baseOptions, dangerouslySkipPermissions: true });

      const [, args, opts] = mockExeca.mock.calls[0] as [string, string[], any];
      // Prompt is on stdin, print flags are set, and the prompt is NOT an argv.
      expect(opts).toMatchObject({ input: 'Do the thing' });
      expect(opts.stdin).toBeUndefined();
      expect(args).toContain('--print');
      expect(args).toContain('--verbose');
      expect(args).toEqual(expect.arrayContaining(['--output-format', 'stream-json']));
      expect(args).not.toContain('-p');
      expect(args).not.toContain('Do the thing');
    });

    it('never puts a >128 KiB prompt into argv (E2BIG regression)', async () => {
      mockExeca.mockResolvedValue({ stdout: 'ok', exitCode: 0, failed: false } as any);
      const bigPrompt = 'x'.repeat(200_000); // over MAX_ARG_STRLEN

      await provider.invoke({ ...baseOptions, prompt: bigPrompt, dangerouslySkipPermissions: true });

      const [, args, opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts).toMatchObject({ input: bigPrompt });
      // No single argv element is anywhere near the 128 KiB single-arg ceiling.
      for (const a of args) expect(a.length).toBeLessThan(1024);
    });

    it('closes stdin (stdin: ignore) when there is no prompt', async () => {
      mockExeca.mockResolvedValue({ stdout: 'ok', exitCode: 0, failed: false } as any);

      // InvokeOptions declares `prompt` required, but the CLI treats an
      // absent prompt as a real, supported runtime state (stdin closed
      // rather than fed). Deliberately construct that out-of-type value to
      // exercise the no-prompt path.
      await provider.invoke({
        ...baseOptions,
        prompt: undefined as unknown as string,
        dangerouslySkipPermissions: true,
      });

      const [, args, opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts).toMatchObject({ stdin: 'ignore' });
      expect(opts.input).toBeUndefined();
      expect(args).toEqual(expect.arrayContaining(['--print', '--output-format', 'stream-json', '--verbose']));
    });

    it('starts a fresh Claude session when handed resume: true', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'ok',
        exitCode: 0,
        failed: false,
      } as any);

      await provider.invoke({ ...baseOptions, resume: true, dangerouslySkipPermissions: true });

      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).toContain('--session-id');
      expect(args).not.toContain('--resume');
      // resume: true is suppressed AND the supplied id is replaced with a
      // fresh one, so the CLI cannot resurrect the prior conversation.
      expect(args).not.toContain('abc-123');
    });

    it('includes --dangerously-skip-permissions when specified', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'ok',
        exitCode: 0,
        failed: false,
      } as any);

      await provider.invoke({ ...baseOptions, dangerouslySkipPermissions: true });

      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).toContain('--dangerously-skip-permissions');
    });

    it('excludes --dangerously-skip-permissions when not specified', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'ok',
        exitCode: 0,
        failed: false,
      } as any);

      await provider.invoke({ ...baseOptions, dangerouslySkipPermissions: false });

      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).not.toContain('--dangerously-skip-permissions');
    });

    it('maps read-only review to Claude restricted mode without changing its environment', async () => {
      mockExeca.mockResolvedValue({ stdout: 'ok', exitCode: 0, failed: false } as any);

      await provider.invoke({
        ...baseOptions,
        readOnlyReview: true,
        dangerouslySkipPermissions: true,
      });
      const [, readOnlyArgs, readOnlyOptions] = mockExeca.mock.calls[0] as [string, string[], any];

      mockExeca.mockClear();
      await provider.invoke({ ...baseOptions, dangerouslySkipPermissions: true });
      const [, ordinaryArgs, ordinaryOptions] = mockExeca.mock.calls[0] as [string, string[], any];

      expect(readOnlyArgs).toContain('--restricted');
      expect(readOnlyArgs[readOnlyArgs.indexOf('--tools') + 1]).toBe('Read,Grep,Glob,Bash');
      const allowedTools = readOnlyArgs[readOnlyArgs.indexOf('--allowedTools') + 1];
      expect(allowedTools).toBe(
        [
          'Bash(git show:*)',
          'Bash(git diff:*)',
          'Bash(git log:*)',
          'Bash(git ls-tree:*)',
          'Bash(git ls-files:*)',
          'Bash(git cat-file:*)',
          'Bash(git rev-parse:*)',
          'Bash(git blame:*)',
          'Bash(git grep:*)',
        ].join(','),
      );
      expect(allowedTools).not.toMatch(
        /Edit|Write|NotebookEdit|mcp|Bash\((?!git (?:show|diff|log|ls-tree|ls-files|cat-file|rev-parse|blame|grep):)/i,
      );
      expect(readOnlyArgs[readOnlyArgs.indexOf('--disallowedTools') + 1]).toBe(
        'Bash(gh:*),Bash(ai-conductor:*),Bash(conduct:*),Bash(conduct-ts:*)',
      );
      expect(readOnlyArgs).toContain('--strict-mcp-config');
      expect(readOnlyArgs).not.toContain('--dangerously-skip-permissions');
      expect(readOnlyOptions.env).toEqual(ordinaryOptions.env);
      expect(ordinaryArgs).toContain('--dangerously-skip-permissions');
    });

    it('detects rate limit in output', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Error: rate limit exceeded',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result.rateLimited).toBe(true);
      expect(result.success).toBe(false);
    });

    it.each([
      {
        name: 'does not classify a quoted rate-limit error after the terminal result begins with ordinary prose',
        result:
          'The prior output quoted Error 429: rate limit exceeded and overloaded, but this dispatch failed elsewhere.',
        stderr: '',
        rateLimited: undefined,
      },
      {
        name: 'classifies an API Error 429 at the terminal result start',
        result: 'API Error: 429\n{"error":"rate limited"}',
        stderr: '',
        rateLimited: true,
      },
      {
        name: 'classifies an API Error 529 at the start of a later stderr line',
        result: 'ordinary failure',
        stderr: 'unrelated diagnostic\nAPI Error: 529 Overloaded',
        rateLimited: true,
      },
      {
        name: 'classifies an Error rate-limit signature at the start of a later stderr line',
        result: 'ordinary failure',
        stderr: 'unrelated diagnostic\nError: rate limit exceeded, please retry later',
        rateLimited: true,
      },
      {
        name: 'does not classify an unrelated Error line',
        result: 'ordinary failure',
        stderr: 'Error: ENOENT',
        rateLimited: undefined,
      },
    ])('Task 7: $name after a Claude session did work', async ({ result, stderr, rateLimited }) => {
      mockExeca.mockResolvedValue({
        stdout: JSON.stringify({ type: 'result', result, num_turns: 5 }),
        stderr,
        exitCode: 1,
        failed: true,
      } as any);

      const invocation = await provider.invoke(baseOptions);

      expect(invocation.rateLimited).toBe(rateLimited);
    });

    it.each([
      {
        name: 'keeps the loose stdout match when the session reported zero turns',
        result: 'rate limit exceeded',
        numTurns: 0,
        stderr: '',
        exitCode: 1,
        rateLimited: true,
      },
      {
        name: 'keeps the loose stderr match when the session reported no turn count',
        result: 'ordinary failure',
        numTurns: undefined,
        stderr: 'request failed with status 429',
        exitCode: 1,
        rateLimited: true,
      },
      {
        name: 'does not apply the plain-error match on a zero exit after work',
        result: 'API Error: 429',
        numTurns: 5,
        stderr: '',
        exitCode: 0,
        rateLimited: undefined,
      },
      {
        name: 'keeps the session-limit notice on a zero exit',
        result: "You've hit your session limit · resets 3:20pm (America/New_York)",
        numTurns: 5,
        stderr: '',
        exitCode: 0,
        rateLimited: true,
      },
    ])('Task 8: $name', async ({ result, numTurns, stderr, exitCode, rateLimited }) => {
      mockExeca.mockResolvedValue({
        stdout: JSON.stringify({
          type: 'result',
          result,
          ...(numTurns === undefined ? {} : { num_turns: numTurns }),
        }),
        stderr,
        exitCode,
        failed: exitCode !== 0,
      } as any);

      const invocation = await provider.invoke(baseOptions);

      expect(invocation.rateLimited).toBe(rateLimited);
    });

    it('returns success for exit code 0', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Done!',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result.success).toBe(true);
      expect(result.output).toBe('Done!');
      expect(result.exitCode).toBe(0);
    });

    it('returns failure with clear message when claude binary not found', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'ENOENT',
        exitCode: 127,
        failed: true,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result.success).toBe(false);
      expect(result.output).toMatch(/not found/i);
    });

    it('classifies only anchored ENOENT and exit 127 as run-wide provider unavailability', async () => {
      const missingOutput = "LLM provider 'claude' not found. Install it or check your PATH.";
      const cases = [
        {
          name: 'structured ENOENT',
          response: {
            stdout: '',
            stderr: '',
            exitCode: undefined,
            code: 'ENOENT',
            shortMessage: 'spawn claude ENOENT',
            failed: true,
          },
          expected: {
            output: missingOutput,
            providerUnavailable: true,
            providerUnavailableScope: 'run',
            providerUnavailableReason: missingOutput,
          },
        },
        {
          name: 'exit 127',
          response: {
            stdout: '',
            stderr: 'shell could not execute command',
            exitCode: 127,
            failed: true,
          },
          expected: {
            output: missingOutput,
            providerUnavailable: true,
            providerUnavailableScope: 'run',
            providerUnavailableReason: missingOutput,
          },
        },
        {
          name: 'misleading prose',
          response: {
            stdout: '',
            stderr: 'The docs say the claude executable was not found',
            exitCode: 1,
            failed: true,
          },
          expected: {
            output: 'The docs say the claude executable was not found',
          },
        },
        {
          name: 'authentication',
          response: {
            stdout: '',
            stderr: 'Invalid API key',
            exitCode: 1,
            failed: true,
          },
          expected: {
            output: 'Invalid API key',
            authFailure: true,
          },
        },
        {
          name: 'model',
          response: {
            stdout: '',
            stderr: 'Invalid model name: claude-bogus',
            exitCode: 1,
            failed: true,
          },
          expected: {
            output: 'Invalid model name: claude-bogus',
            modelUnavailable: true,
          },
        },
        {
          name: 'rate limit',
          response: {
            stdout: '',
            stderr: 'Error: rate limit exceeded',
            exitCode: 1,
            failed: true,
          },
          expected: {
            output: 'Error: rate limit exceeded',
            rateLimited: true,
          },
        },
      ] as const;
      const observed = [];

      for (const fixture of cases) {
        mockExeca.mockResolvedValue(fixture.response as any);
        const result = await provider.invoke(baseOptions);
        observed.push({
          name: fixture.name,
          output: result.output,
          providerUnavailable: result.providerUnavailable,
          providerUnavailableScope: result.providerUnavailableScope,
          providerUnavailableReason: result.providerUnavailableReason,
          authFailure: result.authFailure,
          modelUnavailable: result.modelUnavailable,
          rateLimited: result.rateLimited,
        });
      }

      expect(observed).toEqual(
        cases.map(({ name, expected }) => ({
          name,
          output: expected.output,
          providerUnavailable: 'providerUnavailable' in expected ? expected.providerUnavailable : undefined,
          providerUnavailableScope:
            'providerUnavailableScope' in expected ? expected.providerUnavailableScope : undefined,
          providerUnavailableReason:
            'providerUnavailableReason' in expected ? expected.providerUnavailableReason : undefined,
          authFailure: 'authFailure' in expected ? expected.authFailure : undefined,
          modelUnavailable: 'modelUnavailable' in expected ? expected.modelUnavailable : undefined,
          rateLimited: 'rateLimited' in expected ? expected.rateLimited : undefined,
        })),
      );
    });

    it('detects model-unavailable from a not_found_error API response', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-bogus"}}',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result.modelUnavailable).toBe(true);
      expect(result.success).toBe(false);
    });

    it('detects model-unavailable from an "Invalid model name" CLI message', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'Invalid model name: bogus',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.modelUnavailable).toBe(true);
      expect(result.success).toBe(false);
    });

    it('treats "out of usage credits" (on a ZERO exit code) as modelUnavailable and NOT success', async () => {
      mockExeca.mockResolvedValue({
        stdout: "You're out of usage credits. Run /usage-credits to keep using Fable 5 or /model to switch models.",
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      // Soft notice rides exit 0, but the model can't run → ladder must engage.
      expect(result.modelUnavailable).toBe(true);
      // And it is NOT a real success — no work was done, no artifact written.
      expect(result.success).toBe(false);
    });

    it('treats the monthly spend limit notice as modelUnavailable and NOT success', async () => {
      mockExeca.mockResolvedValue({
        stdout: "You've hit your monthly spend limit. /model to switch models.",
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result).toMatchObject({ modelUnavailable: true, success: false });
      expect(result.rateLimited).toBeUndefined();
    });

    it('does not flag modelUnavailable when prose quotes the monthly spend limit message', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'The incident report quotes "You\'ve hit your monthly spend limit" as an example.',
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.modelUnavailable).toBeUndefined();
    });

    it('does not flag modelUnavailable for "model" appearing in unrelated prose', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'error: model output truncated mid-stream',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.modelUnavailable).toBeUndefined();
    });

    it('flags rateLimited (not modelUnavailable) for a 429 overloaded response', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'Error: 429 overloaded, please retry later',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.modelUnavailable).toBeUndefined();
    });

    // Task 17: Session-limit classification family (observed 2026-07-03 incident)
    it('detects LITERAL session-limit message with reset time', async () => {
      const observedMessage = "You've hit your session limit · resets 3:20pm (America/New_York)";
      mockExeca.mockResolvedValue({
        stdout: observedMessage,
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.success).toBe(false);
      expect(result.waitSeconds).toBeDefined();
    });

    it('detects weekly-limit message with reset time on exit 0', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-22T20:00:00-04:00'));
      mockExeca.mockResolvedValue({
        stdout: "You've hit your weekly limit · resets 9pm (America/New_York)",
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      try {
        const now = Date.now();
        const result = await provider.invoke({ ...baseOptions, interactive: true });

        expect(result.rateLimited).toBe(true);
        expect(result.success).toBe(false);
        expect(typeof result.deadline).toBe('number');
        expect(result.deadline).toBeGreaterThan(now);
      } finally {
        vi.useRealTimers();
      }
    });

    it('resolves a weekly-limit deadline to the next 9pm in America/New_York', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-03T16:00:00Z'));
      mockExeca.mockResolvedValue({
        stdout: "You've hit your weekly limit · resets 9pm (America/New_York)",
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      try {
        const result = await provider.invoke({ ...baseOptions, interactive: true });

        expect(result.rateLimited).toBe(true);
        expect(result.success).toBe(false);
        expect(result.deadline).toBe(Date.parse('2026-07-04T01:00:00Z'));
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      "You've hit your daily limit · resets 3:20pm (America/New_York)",
      "You've hit your usage limit · resets 3:20pm (America/New_York)",
      "You've hit your session limit · resets 3:20pm (America/New_York)",
    ])('classifies %s as rateLimited', async (stdout) => {
      mockExeca.mockResolvedValue({
        stdout,
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });

      expect(result.rateLimited).toBe(true);
      expect(result.success).toBe(false);
    });

    it('classifies a weekly limit before trailing auth-failure prose', async () => {
      mockExeca.mockResolvedValue({
        stdout: "You've hit your weekly limit · resets 9pm (America/New_York). Failed to authenticate. API Error: 401",
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);

      expect(result.rateLimited).toBe(true);
      expect(result.authFailure).toBeUndefined();
      expect(result.success).toBe(false);
      expect(result.waitSeconds).toBeDefined();
    });

    it('keeps an ordinary ENOENT error unclassified as a rate limit', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Error: ENOENT reading .docs/plans/x.md',
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);

      expect(result.rateLimited).toBeUndefined();
      expect(result.success).toBe(false);
      expect(result.waitSeconds).toBeUndefined();
      expect(result.deadline).toBeUndefined();
    });

    it('keeps a prose mention of weekly limit successful and unclassified', async () => {
      const stdout = 'Discussion about weekly limit policies in documentation';
      mockExeca.mockResolvedValue({
        stdout,
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });

      expect(result.rateLimited).toBeUndefined();
      expect(result.success).toBe(true);
      expect(detectsSessionLimit(stdout)).toBe(false);
    });

    it('detects usage-limit variant as rateLimited', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'usage limit reached · resets 3:20pm (America/New_York)',
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.success).toBe(false);
    });

    it('detects "session limit reached" variant as rateLimited', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'session limit reached · resets 5:45pm (America/New_York)',
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.success).toBe(false);
    });

    it('detects "session limit" (short form) variant as rateLimited', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'session limit · resets tomorrow',
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.success).toBe(false);
    });

    it('treats exit-0 session-limit message as rateLimited and NOT success (mirrors outOfCredits)', async () => {
      mockExeca.mockResolvedValue({
        stdout: "You've hit your session limit · resets 3:20pm (America/New_York)",
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      // Soft notice rides exit 0, but rate limit is still in effect → must wait and retry.
      expect(result.rateLimited).toBe(true);
      // And it is NOT a real success — no work was done, no artifact written.
      expect(result.success).toBe(false);
      expect(result.waitSeconds).toBeDefined();
    });

    it('does not flag rateLimited when message has session-limit-like word in prose (no reset time)', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Discussion about session limit policies in documentation',
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result.rateLimited).toBeUndefined();
      expect(result.success).toBe(true);
    });

    it('preserves precedence: session-limit classifies before auth-failure check', async () => {
      // A contrived case where message matches both session-limit AND auth patterns
      // (unlikely in practice, but tests the precedence)
      mockExeca.mockResolvedValue({
        stdout: "You've hit your session limit and are not logged in",
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.authFailure).toBeUndefined();
    });

    it('preserves model-unavailable classification over incidental auth-shaped output', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Invalid API key supplied while resolving Invalid model name: claude-bogus',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);

      expect({
        authFailure: result.authFailure,
        modelUnavailable: result.modelUnavailable,
      }).toEqual({
        authFailure: undefined,
        modelUnavailable: true,
      });
    });

    // Regression test for acceptance test: verify the EXACT observed message is classified
    it('acceptance regression: EXACT observed message yields rateLimited and proper waitSeconds', async () => {
      const observedMessage = "You've hit your session limit · resets 3:20pm (America/New_York)";
      mockExeca.mockResolvedValue({
        stdout: observedMessage,
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.success).toBe(false);
      expect(result.waitSeconds).toBeDefined();
      expect(result.waitSeconds).toBeGreaterThan(0);
    });

    it('does not flag modelUnavailable when the binary is missing (exit 127/ENOENT)', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'ENOENT',
        exitCode: 127,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.success).toBe(false);
      expect(result.output).toMatch(/not found/i);
      expect(result.modelUnavailable).toBeUndefined();
    });

    it('detects auth failure from "Not logged in. Please run /login" message', async () => {
      const stdout = 'Not logged in. Please run /login';
      mockExeca.mockResolvedValue({
        stdout,
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.authFailure).toBe(true);
      expect(result.rateLimited).toBeUndefined();
      expect(result.success).toBe(false);
      expect(detectsSessionLimit(stdout)).toBe(false);
    });

    it('detects auth failure from "Please run /login" message', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Please run /login to authenticate',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.authFailure).toBe(true);
      expect(result.success).toBe(false);
    });

    it('detects auth failure from "Invalid API key" message', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Invalid API key',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.authFailure).toBe(true);
      expect(result.success).toBe(false);
    });

    it('detects auth failure from observed "Failed to authenticate. API Error: 401 Invalid bearer token" (text mode)', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Failed to authenticate. API Error: 401 Invalid bearer token',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.authFailure).toBe(true);
      expect(result.success).toBe(false);
    });

    it('detects auth failure from "Failed to authenticate. API Error: 401 Invalid bearer token" embedded in longer output', async () => {
      mockExeca.mockResolvedValue({
        stdout:
          'Starting session...\nConnecting to API...\nFailed to authenticate. API Error: 401 Invalid bearer token\nExiting with error.',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.authFailure).toBe(true);
      expect(result.success).toBe(false);
    });

    it('does not flag authFailure on a bare "401" mentioned in prose', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'The mock server expects a 401 response for this case',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.authFailure).toBeUndefined();
    });

    it('includes --name when sessionName provided', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'ok',
        exitCode: 0,
        failed: false,
      } as any);

      await provider.invoke({ ...baseOptions, sessionName: 'my-feature' });

      const [, args] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(args).toContain('--name');
      expect(args).toContain('my-feature');
    });

    // Negative cases: auth failure should NOT match in these scenarios
    it('does not flag authFailure on exit code 0 even if output mentions "Not logged in"', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Success: Not logged in message mentioned but exit is 0',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result.success).toBe(true);
      expect(result.authFailure).toBeUndefined();
    });

    it('does not flag authFailure when MODEL_UNAVAILABLE_RE matches', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'Invalid model name: claude-bogus',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.modelUnavailable).toBe(true);
      expect(result.authFailure).toBeUndefined();
      expect(result.success).toBe(false);
    });

    it('does not flag authFailure when rate-limit is detected', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'Error: rate limit exceeded, please retry later',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.authFailure).toBeUndefined();
      expect(result.success).toBe(false);
    });

    it('Task 2 pin: session-limit precedence holds over extended auth patterns (failed to authenticate)', async () => {
      // Message matches BOTH session-limit AND the new auth patterns from Task 1.
      mockExeca.mockResolvedValue({
        stdout:
          "You've hit your session limit · resets 3:20pm (America/New_York). Failed to authenticate. API Error: 401 Invalid bearer token",
        stderr: '',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.authFailure).toBeUndefined();
    });

    it('Task 2 pin: rate-limit precedence holds over extended auth patterns (invalid bearer token)', async () => {
      mockExeca.mockResolvedValue({
        stdout: '',
        stderr: 'Error: rate limit exceeded. Invalid bearer token. API Error: 401',
        exitCode: 1,
        failed: true,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.rateLimited).toBe(true);
      expect(result.authFailure).toBeUndefined();
    });

    it('Task 2 pin: exit code 0 with auth-shaped text does not classify as authFailure', async () => {
      mockExeca.mockResolvedValue({
        stdout: 'Note: previously failed to authenticate. API Error: 401 Invalid bearer token, but retry succeeded.',
        stderr: '',
        exitCode: 0,
        failed: false,
      } as any);

      const result = await provider.invoke(baseOptions);
      expect(result.authFailure).toBeUndefined();
    });

    describe('Task 18: deadline-first timezone-aware reset parse with clamp', () => {
      it('parses reset time in America/New_York timezone and returns deadline', async () => {
        mockExeca.mockResolvedValue({
          stdout: "You've hit your session limit · resets 3:20pm (America/New_York)",
          stderr: '',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke({ ...baseOptions });
        const afterInvoke = Date.now();

        expect(result.rateLimited).toBe(true);
        expect(result.waitSeconds).toBeDefined();
        expect(result.deadline).toBeDefined();
        // Deadline should be in the future and within reasonable bounds
        if (result.deadline) {
          const deadlineDelta = result.deadline - afterInvoke;
          expect(deadlineDelta).toBeGreaterThan(0);
          // Should not be unreasonably far in the future
          expect(deadlineDelta).toBeLessThanOrEqual(24 * 3600 * 1000); // Not more than 24 hours
        }
      });

      it('unknown timezone falls back to default waitSeconds without deadline', async () => {
        mockExeca.mockResolvedValue({
          stdout: "You've hit your session limit · resets 3:20pm (America/Unknown)",
          stderr: '',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke({ ...baseOptions });

        expect(result.rateLimited).toBe(true);
        // Should not have a parsed deadline (unknown timezone)
        expect(result.deadline).toBeUndefined();
        // Should still have fallback waitSeconds
        expect(result.waitSeconds).toBeDefined();
        expect(result.waitSeconds).toBeGreaterThan(0);
      });

      it('midnight rollover handled correctly (future midnight)', async () => {
        mockExeca.mockResolvedValue({
          stdout: "You've hit your session limit · resets 11:59pm (America/New_York)",
          stderr: '',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke({ ...baseOptions });

        expect(result.rateLimited).toBe(true);
        expect(result.deadline).toBeDefined();
        if (result.deadline) {
          // Should be a reasonable wait time (not negative/wrapped)
          const deadlineDelta = result.deadline - Date.now();
          expect(deadlineDelta).toBeGreaterThan(0);
        }
      });

      it('exactly ONE timer arm per deadline (no re-probe before deadline)', async () => {
        // This test verifies that when we parse a deadline, we use it once for episode.enter()
        // and don't re-arm timers before the deadline. This is structural — checked via
        // conductor wiring, not here, but we verify the deadline is well-formed.
        mockExeca.mockResolvedValue({
          stdout: "You've hit your session limit · resets 3:20pm (America/New_York)",
          stderr: '',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke({ ...baseOptions });

        expect(result.rateLimited).toBe(true);
        expect(result.deadline).toBeDefined();
        // Deadline is an absolute timestamp (ms since epoch), usable for single episode.enter() call
        if (result.deadline) {
          expect(typeof result.deadline).toBe('number');
          expect(result.deadline).toBeGreaterThan(Date.now());
        }
      });
    });

    describe('rate-limit waitSeconds parsing', () => {
      it('reports an exact two-hour wait from rate-limited output', async () => {
        mockExeca.mockResolvedValue({
          stdout: '',
          stderr: 'Error: rate limit exceeded, try again in 2 hours',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke(baseOptions);

        expect(result).toMatchObject({ rateLimited: true, waitSeconds: 7200 });
      });

      it('parses waitSeconds from rate-limited output with reset time (happy path)', async () => {
        mockExeca.mockResolvedValue({
          stdout: '',
          stderr: 'Error: rate limit exceeded, resets at 23:00',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke(baseOptions);
        expect(result.rateLimited).toBe(true);
        expect(result.waitSeconds).toBeDefined();
        expect(typeof result.waitSeconds).toBe('number');
        expect(result.waitSeconds).toBeGreaterThan(0);
      });

      it('returns default 300 seconds when rate-limited output has no parseable reset time', async () => {
        mockExeca.mockResolvedValue({
          stdout: '',
          stderr: 'Error: rate limit exceeded, try again later',
          exitCode: 1,
          failed: true,
        } as any);

        const result = await provider.invoke(baseOptions);
        expect(result.rateLimited).toBe(true);
        expect(result.waitSeconds).toBe(300);
      });

      it('does not populate waitSeconds on non-rate-limited success', async () => {
        mockExeca.mockResolvedValue({
          stdout: 'Done!',
          exitCode: 0,
          failed: false,
        } as any);

        const result = await provider.invoke(baseOptions);
        expect(result.rateLimited).toBeUndefined();
        expect(result.waitSeconds).toBeUndefined();
      });
    });
  });

  describe('Task 17: Session-limit acceptance validation', () => {
    it('simulates acceptance test scenario: session-limit message with exitCode 1', async () => {
      const SESSION_LIMIT_MESSAGE = "You've hit your session limit · resets 3:20pm (America/New_York)";

      // Simulate the acceptance test mock: first call returns rate limit, second call succeeds
      let callCount = 0;
      mockExeca.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return { stdout: SESSION_LIMIT_MESSAGE, stderr: '', exitCode: 1, failed: true } as any;
        }
        return { stdout: 'done', stderr: '', exitCode: 0, failed: false } as any;
      });

      const provider = new ClaudeProvider(dispatchGitGuard, undefined, mockExeca as never);

      // First call should detect rate limit
      const result1 = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result1.rateLimited).toBe(true);
      expect(result1.success).toBe(false);
      expect(result1.waitSeconds).toBeDefined();

      // Second call should succeed
      const result2 = await provider.invoke({ ...baseOptions, interactive: true });
      expect(result2.success).toBe(true);
      expect(result2.rateLimited).toBeUndefined();
    });
  });

  describe('effort env var', () => {
    it('passes CLAUDE_CODE_EFFORT_LEVEL via execa env when effort set', async () => {
      mockExeca.mockResolvedValue({ stdout: '', exitCode: 0, failed: false } as any);

      await provider.invoke({ ...baseOptions, effort: 'xhigh' });

      const [, , opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts.env).toBeDefined();
      expect(opts.env.CLAUDE_CODE_EFFORT_LEVEL).toBe('xhigh');
    });

    it('passes the parent env plus the daemon-session marker with tmux targets masked when effort is not set', async () => {
      mockExeca.mockResolvedValue({ stdout: '', exitCode: 0, failed: false } as any);

      await provider.invoke({ ...baseOptions });

      const [, , opts] = mockExeca.mock.calls[0] as [string, string[], any];
      // The env is always passed now (it carries CONDUCT_DAEMON_SESSION=1 for
      // the conduct-ts entry guard) but adds no effort override: parent env
      // plus the marker, with tmux target variables masked.
      expect(opts.env.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
      expect(opts.env.CONDUCT_DAEMON_SESSION).toBe('1');
      expect(opts.env).toEqual({
        ...process.env,
        CONDUCT_DAEMON_SESSION: '1',
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
        TMUX: undefined,
        TMUX_PANE: undefined,
      });
    });

    it('disables background tasks so no subagent outlives the print-mode turn (#2599)', async () => {
      mockExeca.mockResolvedValue({ stdout: '', exitCode: 0, failed: false } as any);
      const prior = process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;
      process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';
      try {
        await provider.invoke({ ...baseOptions });
        const [, , opts] = mockExeca.mock.calls[0] as [string, string[], any];
        expect(opts.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe('1');
      } finally {
        if (prior === undefined) delete process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;
        else process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = prior;
      }
    });

    it('invokeInteractive also forwards the effort env var', async () => {
      mockExeca.mockResolvedValue({ exitCode: 0 } as any);

      await provider.invoke({ ...baseOptions, effort: 'high' });

      const [, , opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts.env?.CLAUDE_CODE_EFFORT_LEVEL).toBe('high');
    });

    it('delivers the print-mode prompt on stdin, never as a -p argv value (#829)', async () => {
      mockExeca.mockResolvedValue({ exitCode: 0 } as any);
      await provider.invoke({ ...baseOptions, interactive: false });
      const [, args, opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts).toMatchObject({ input: 'Do the thing' });
      // The machine envelope selects print mode — `-p` used to do that implicitly.
      expect(args).toContain('--print');
      expect(args).not.toContain('-p');
      expect(args).not.toContain('Do the thing');
      expect(args).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--verbose']));
    });

    it('keeps a prompt larger than MAX_ARG_STRLEN out of argv entirely', async () => {
      // A single argv entry is capped at 32 * PAGE_SIZE (128 KiB on Linux).
      // Exceeding it makes exec() fail with E2BIG before claude starts, which
      // surfaces as a 0-turn empty result the engine reads as a malformed
      // provider artifact — three of those exhaust build_review's mechanical
      // fault allowance and HALT the feature.
      const oversized = 'x'.repeat(200_000);
      mockExeca.mockResolvedValue({ exitCode: 0 } as any);
      await provider.invoke({ ...baseOptions, prompt: oversized, interactive: false });
      const [, args, opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts).toMatchObject({ input: oversized });
      const longestArg = Math.max(...args.map((a) => Buffer.byteLength(a, 'utf8')));
      expect(longestArg).toBeLessThan(131_072);
    });

    it('captures print-mode output without inheriting it, even with no diagnostic log (#3337)', async () => {
      // A print-mode dispatch emits stream-json. Inheriting it wrote raw
      // provider JSON into whatever stdout the parent had: under the
      // child-process executor that is daemon.log. Live visibility on a
      // non-REPL dispatch comes from the stream consumer instead
      // (adr-2026-08-24-streaming-dispatch-requests-the-machine-envelope D3).
      mockExeca.mockResolvedValue({ exitCode: 0 } as any);
      await provider.invoke({ ...baseOptions, interactive: false });
      const [, , opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts.stdout).toBe('pipe');
      expect(opts.stderr).toBe('pipe');
    });

    it('inherits REPL input while streaming and capturing output', async () => {
      mockExeca.mockResolvedValue({ exitCode: 0 } as any);
      await provider.invoke({ ...baseOptions, interactive: true });
      const [, , opts] = mockExeca.mock.calls[0] as [string, string[], any];
      expect(opts).toMatchObject({
        stdin: 'inherit',
        stdout: ['pipe', 'inherit'],
        stderr: ['pipe', 'inherit'],
      });
    });
  });

  it('streams interactive output and returns classified completion', async () => {
    const missingOutput = "LLM provider 'claude' not found. Install it or check your PATH.";
    const cases = [
      {
        name: 'success',
        response: {
          stdout: JSON.stringify({ type: 'result', result: 'Done!' }),
          stderr: '',
          exitCode: 0,
          failed: false,
        },
        expected: { success: true, output: 'Done!', exitCode: 0 },
      },
      {
        name: 'model unavailable',
        response: {
          stdout: '',
          stderr: 'There is an issue with the selected model; it may not exist',
          exitCode: 1,
          failed: true,
        },
        expected: {
          success: false,
          output: 'There is an issue with the selected model; it may not exist',
          exitCode: 1,
          modelUnavailable: true,
        },
      },
      {
        name: 'missing executable',
        interactive: true,
        response: {
          stdout: '',
          stderr: '',
          exitCode: undefined,
          code: 'ENOENT',
          failed: true,
        },
        expected: {
          success: false,
          output: missingOutput,
          exitCode: 1,
          providerUnavailable: true,
          providerUnavailableScope: 'run',
          providerUnavailableReason: missingOutput,
        },
      },
      {
        name: 'authentication',
        response: {
          stdout: '',
          stderr: 'Not logged in. Please run /login.',
          exitCode: 1,
          failed: true,
        },
        expected: {
          success: false,
          output: 'Not logged in. Please run /login.',
          exitCode: 1,
          authFailure: true,
        },
      },
      {
        name: 'rate limit',
        response: {
          stdout: '',
          stderr: 'Error 429: rate limit exceeded',
          exitCode: 1,
          failed: true,
        },
        expected: {
          success: false,
          output: 'Error 429: rate limit exceeded',
          exitCode: 1,
          rateLimited: true,
          waitSeconds: 300,
        },
      },
    ] as const;
    const observed = [];

    for (const fixture of cases) {
      mockExeca.mockResolvedValue(fixture.response as any);
      const result = await provider.invoke({
        ...baseOptions,
        ...('interactive' in fixture && fixture.interactive ? { interactive: true } : {}),
      });
      const [, , execaOptions] = mockExeca.mock.calls.at(-1) as [string, string[], any];
      observed.push({
        name: fixture.name,
        result:
          result === undefined
            ? undefined
            : {
                success: result.success,
                output: result.output,
                exitCode: result.exitCode,
                modelUnavailable: result.modelUnavailable,
                providerUnavailable: result.providerUnavailable,
                providerUnavailableScope: result.providerUnavailableScope,
                providerUnavailableReason: result.providerUnavailableReason,
                authFailure: result.authFailure,
                rateLimited: result.rateLimited,
                waitSeconds: result.waitSeconds,
              },
        stdin: execaOptions.stdin,
        stdout: execaOptions.stdout,
        stderr: execaOptions.stderr,
      });
    }

    expect(observed).toEqual(
      cases.map(({ name, expected }) => ({
        name,
        result: {
          success: expected.success,
          output: expected.output,
          exitCode: expected.exitCode,
          modelUnavailable: 'modelUnavailable' in expected ? expected.modelUnavailable : undefined,
          providerUnavailable: 'providerUnavailable' in expected ? expected.providerUnavailable : undefined,
          providerUnavailableScope:
            'providerUnavailableScope' in expected ? expected.providerUnavailableScope : undefined,
          providerUnavailableReason:
            'providerUnavailableReason' in expected ? expected.providerUnavailableReason : undefined,
          authFailure: 'authFailure' in expected ? expected.authFailure : undefined,
          rateLimited: 'rateLimited' in expected ? expected.rateLimited : undefined,
          waitSeconds: 'waitSeconds' in expected ? expected.waitSeconds : undefined,
        },
        // Print mode now carries the prompt on `input`, so no explicit stdin
        // mode is set; the interactive ('missing executable') case still
        // inherits the terminal.
        stdin: name === 'missing executable' ? 'inherit' : undefined,
        stdout: name === 'missing executable' ? ['pipe', 'inherit'] : 'pipe',
        stderr: name === 'missing executable' ? ['pipe', 'inherit'] : 'pipe',
      })),
    );
  });
});

describe('parseRateLimitWaitSeconds - direct unit tests for timezone parsing', () => {
  it('rolls a weekly-limit deadline after 9pm to the following day', () => {
    const now = new Date('2026-07-04T02:30:00Z');
    const message = "You've hit your weekly limit · resets 9pm (America/New_York)";

    const result = parseRateLimitWaitSeconds(message, { now });

    expect(result.deadline).toBe(Date.parse('2026-07-05T01:00:00Z'));
  });

  it('parses reset time in America/New_York timezone and returns deadline', () => {
    // Task 18: Test with injected "now" time to verify clamping
    // 2026-07-03T18:05:54Z is 13:05:54 EDT (UTC-4)
    // Reset at 3:20pm (15:20) EDT = ~2h 14m 6s ≈ 8046s, clamped to 3600s
    const now = new Date('2026-07-03T18:05:54Z');
    const message = "You've hit your session limit · resets 3:20pm (America/New_York)";

    const result = (parseRateLimitWaitSeconds as any)(message, { now });

    expect(result.waitSeconds).toBeDefined();
    expect(result.deadline).toBeDefined();
    if (result.deadline) {
      // Deadline should be clamped to 3600s
      const waitMs = result.deadline - now.getTime();
      expect(waitMs).toBeLessThanOrEqual(3600000); // 3600s in ms
      expect(waitMs).toBeGreaterThan(0);
    }
  });

  it('past deadline (today) rolls to tomorrow and clamps', () => {
    // 2026-07-03T20:05:54Z is 16:05:54 EDT (4:05:54 PM)
    // Reset at 2:00pm (14:00) EDT was earlier today
    // Should roll to tomorrow at 2:00pm, calculate that delta (~21h 55m), and clamp to 3600s
    const now = new Date('2026-07-03T20:05:54Z');
    const message = "You've hit your session limit · resets 2:00pm (America/New_York)";

    const result = (parseRateLimitWaitSeconds as any)(message, { now });

    expect(result.waitSeconds).toBeDefined();
    expect(result.deadline).toBeDefined();
    if (result.deadline) {
      // Deadline should be clamped to 3600s (1 hour max)
      const waitMs = result.deadline - now.getTime();
      expect(waitMs).toBeGreaterThan(0);
      expect(waitMs).toBeLessThanOrEqual(3600000); // 3600s (clamped)
    }
  });

  it('unknown timezone returns undefined deadline', () => {
    const message = "You've hit your session limit · resets 3:20pm (America/Unknown)";
    const result = (parseRateLimitWaitSeconds as any)(message, { now: new Date() });

    expect(result.waitSeconds).toBeDefined();
    expect(result.deadline).toBeUndefined();
  });

  it('clamping works correctly for very far future times', () => {
    // Time just before reset, so large wait but still gets clamped
    const now = new Date('2026-07-03T14:55:00Z'); // 10:55 AM EDT
    const message = "You've hit your session limit · resets 11:59pm (America/New_York)"; // 23:59 EDT = ~13h away

    const result = (parseRateLimitWaitSeconds as any)(message, { now });

    expect(result.deadline).toBeDefined();
    if (result.deadline) {
      // Should be clamped to 3600s (1 hour)
      const waitMs = result.deadline - now.getTime();
      expect(waitMs).toBeLessThanOrEqual(3600000);
    }
  });
});
