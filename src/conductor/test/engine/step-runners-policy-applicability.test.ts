// Covers: task:8
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { InvokeOptions, InvokeResult, LLMProvider } from '../../src/execution/llm-provider.js';
import { ModelAvailability } from '../../src/engine/model-availability.js';
import { CLAUDE_MODEL_POLICY, CODEX_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import { ProviderRuntimeSet } from '../../src/engine/provider-runtime.js';
import { ProviderSessionStore } from '../../src/engine/provider-session.js';
import { PRD_POLICY_APPLICABILITY_SCHEMA } from '../../src/engine/prd-policy-applicability.js';
import { DefaultStepRunner } from '../../src/engine/step-runners.js';

const terminal = {
  version: 'v1',
  links: [
    {
      findingId: 'finding-1',
      ruleId: 'rule-1',
      behavior: 'display notice',
      relation: 'matches',
      evidence: 'exact passage',
    },
  ],
};
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function subject(key: 'claude' | 'codex', result: InvokeResult, nativeOutputSchema = true) {
  const policy = key === 'claude' ? CLAUDE_MODEL_POLICY : CODEX_MODEL_POLICY;
  const invoke = vi.fn(async (_: InvokeOptions) => result);
  const provider = { invoke, lifecycleCapability: { synchronousSpawnPermit: true } } as unknown as LLMProvider;
  const runtime = {
    key,
    provider,
    lifecycleCapability: { synchronousSpawnPermit: true as const },
    ...(nativeOutputSchema ? { nativeSchemaCapability: { nativeOutputSchema: true as const } } : {}),
    policy,
    builtIn: true,
    availability: new ModelAvailability(policy.modelFallbackLadder),
  };
  const projectRoot = await mkdtemp(join(tmpdir(), 'policy-applicability-'));
  dirs.push(projectRoot);
  return {
    invoke,
    runner: new DefaultStepRunner({ invoke: vi.fn() } as unknown as LLMProvider, 'policy-applicability', projectRoot, {
      config: { llm_provider: key, steps: { remediate: { llm_provider: key } } },
      configuredProviders: [key],
      providerRuntimes: new ProviderRuntimeSet([runtime]),
      sessionStore: new ProviderSessionStore(),
    }),
  };
}

async function runApplicability(runner: DefaultStepRunner) {
  return runner.run(
    'remediate',
    {},
    {
      remediationRequest: {
        mode: 'prd-policy-applicability',
        projection: '{"findings":["finding-1"],"rules":["rule-1"]}',
        nativeSchema: PRD_POLICY_APPLICABILITY_SCHEMA,
      },
    },
  );
}

describe('remediate policy-applicability native-schema dispatch', () => {
  it.each(['claude', 'codex'] as const)(
    'returns the same terminal structured match through %s without prose fallback',
    async (key) => {
      const { runner, invoke } = await subject(key, {
        success: true,
        output: 'prose must not be authority',
        exitCode: 0,
        finalStructuredResult: terminal,
      });

      await expect(runApplicability(runner)).resolves.toMatchObject({ success: true, finalStructuredResult: terminal });

      expect(invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          nativeSchema: PRD_POLICY_APPLICABILITY_SCHEMA,
          prompt: expect.stringContaining('PRD POLICY APPLICABILITY INPUT (engine-owned)'),
        }),
      );
    },
  );

  it('fails closed for an unsupported native-schema capability without invoking a provider', async () => {
    const { runner, invoke } = await subject(
      'claude',
      { success: true, output: 'accept it in prose', exitCode: 0, finalStructuredResult: terminal },
      false,
    );

    await expect(runApplicability(runner)).resolves.toMatchObject({
      success: false,
      output: expect.stringContaining('cannot enforce its native output schema'),
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not treat prose, a missing terminal result, or an unavailable provider as a valid assessment', async () => {
    const missing = await subject('claude', { success: true, output: 'The rule matches.', exitCode: 0 });
    await expect(runApplicability(missing.runner)).resolves.toMatchObject({
      success: false,
      output: 'PRD policy applicability returned no native structured result.',
    });

    const unavailable = await subject('codex', {
      success: false,
      output: 'Provider selected for policy assessment is unavailable.',
      exitCode: 1,
    });
    await expect(runApplicability(unavailable.runner)).resolves.toMatchObject({ success: false });
    expect(unavailable.invoke).toHaveBeenCalledTimes(1);
  });
});
