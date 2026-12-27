// Shared reviewer-step fixtures for review-admission integration tests: real
// projections over temporary Git repositories, with only the provider faked.
import { mkdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';

import type { InvokeOptions, InvokeResult, LLMProvider } from '../../src/execution/llm-provider.js';
import type { ConductorEventEmitter } from '../../src/engine/conductor-event-emitter.js';
import { ModelAvailability } from '../../src/engine/model-availability.js';
import { CLAUDE_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import { ProviderRuntimeSet } from '../../src/engine/provider-runtime.js';
import { ProviderSessionStore } from '../../src/engine/provider-session.js';
import { DefaultStepRunner } from '../../src/engine/step-runners.js';
import { git, type AdmissionRepositories } from './review-admission-fixture.js';

export const SLUG = 'feature';

export const passingPrdJudgment = {
  version: 'v1',
  criterionJudgments: [
    {
      criterion: { storyId: '1', ordinal: 1 },
      grade: 'PASS',
      evidence: 'Happy path is covered.',
      rationale: 'The change covers bounded evidence.',
      requirementAssociations: [],
      evidenceTaskIds: ['1'],
    },
    {
      criterion: { storyId: '1', ordinal: 2 },
      grade: 'PASS',
      evidence: 'Negative path is covered.',
      rationale: 'The change rejects malformed judgments.',
      requirementAssociations: [],
      evidenceTaskIds: ['2'],
    },
  ],
  noOwnerObservations: [],
};

export const approvedAsBuiltVerdict = { version: 'v2', verdict: 'APPROVED', reachability: [], driftNotes: [] };

/** A feature checkout whose plan, stories, PRD and ADRs project for both reviewer gates. */
export async function reviewerRepository(repositories: AdmissionRepositories): Promise<string> {
  const root = await repositories.create({ slug: SLUG, seed: false });
  for (const dir of ['plans', 'stories', 'specs', 'coherence', 'decisions'])
    await mkdir(join(root, '.docs', dir), { recursive: true });
  await writeFile(
    join(root, '.docs', 'plans', 'feature.md'),
    `# Plan\n\n**Stories:** .docs/stories/feature.md\n\n## Technical Approach\nBound the review.\n\n## Architecture Obligation Coverage\n\n| Decision | Disposition | Tasks | Evidence |\n| --- | --- | --- | --- |\n| adr-plan-one#D1 | task | task-1 | the audit dispatches typed evidence |\n\n### Task 1: Project criteria\n\n**Story:** Story 1\n\n**Done when:**\n- the audit dispatches typed evidence\n\n### Task 2: Persist verdict\n\n**Story:** Story 1\n\n**Done when:**\n- the rendered report reflects the persisted judgment\n`,
  );
  await writeFile(
    join(root, '.docs', 'stories', 'feature.md'),
    `# Stories\n\n## Story 1: Audit\n\n**Requirements:** FR-1\n\n### Happy Path\n- Given an active feature, when audited, then the evidence is bounded.\n\n### Negative Paths\n- Given a malformed judgment, when audited, then the engine rejects it.\n`,
  );
  await writeFile(
    join(root, '.docs', 'specs', 'feature.md'),
    `# PRD\n\n## Goals\n- Keep the audit bounded.\n\n## Non-Goals\n- Do not broaden review authority.\n\n## In Scope\n- Typed PRD evidence.\n\n## Out of Scope\n- Legacy Markdown parsing.\n\n## Functional Requirements\n- FR-1: The audit uses typed evidence.\n`,
  );
  await writeFile(
    join(root, '.docs', 'coherence', 'feature.md'),
    `# Coherence\n\n| Row Class | Id | Cited Ids | Verdict | Quote |\n| --- | --- | --- | --- | --- |\n| fr | FR-1 | story-1 | covered | The audit uses typed evidence. |\n| story | story-1 | 1, 2 | covered | Audit ownership remains attributable. |\n`,
  );
  await writeFile(
    join(root, '.docs', 'decisions', 'adr-plan-one.md'),
    `# ADR\n\nStatus: APPROVED\n\n## Decision\n\n1. First plan decision.\n`,
  );
  await writeFile(
    join(root, '.pipeline', 'engine-state.json'),
    JSON.stringify({ feature_desc: SLUG, activePlanPath: '.docs/plans/feature.md' }),
  );
  await writeFile(join(root, 'tracked.ts'), 'export const value = 1;\n');
  await git(root, 'add', '.docs', 'tracked.ts');
  await git(root, 'commit', '-m', 'base');
  await git(root, 'checkout', '-b', 'feature/audit');
  await writeFile(join(root, 'tracked.ts'), 'export const value = 2;\n');
  await git(root, 'add', 'tracked.ts');
  await git(root, 'commit', '-m', 'change');
  // Seed only after the checkout exists, exactly as proven creation does.
  await repositories.create({ slug: SLUG, root });
  return root;
}

/** The production reviewer step runner with a deterministic provider at the adapter seam. */
export function reviewerRunner(
  root: string,
  gate: 'prd_audit' | 'architecture_review_as_built',
  result: InvokeResult | ((options: InvokeOptions) => Promise<InvokeResult>),
  events?: ConductorEventEmitter,
) {
  const invoke = vi.fn(async (options: InvokeOptions) => (typeof result === 'function' ? result(options) : result));
  const provider = { name: 'claude', invoke } as unknown as LLMProvider;
  const sessionStore = new ProviderSessionStore();
  const runtimes = new ProviderRuntimeSet([
    {
      key: 'claude',
      provider,
      lifecycleCapability: { synchronousSpawnPermit: true },
      nativeSchemaCapability: { nativeOutputSchema: true as const },
      policy: CLAUDE_MODEL_POLICY,
      builtIn: true,
      availability: new ModelAvailability(CLAUDE_MODEL_POLICY.modelFallbackLadder),
    },
  ]);
  return {
    invoke,
    runner: new DefaultStepRunner({ invoke: vi.fn() }, `${gate}-attempt`, root, {
      mode: 'auto',
      featureDesc: SLUG,
      config: { llm_provider: 'claude', steps: { [gate]: { llm_provider: 'claude' } } },
      configuredProviders: ['claude'],
      providerRuntimes: runtimes,
      sessionStore,
      ...(events === undefined ? {} : { events }),
      providerExecution: {
        configuredProviders: ['claude'],
        runtimes,
        sessions: sessionStore,
        prepareCandidateSelfHost: async () => {
          const home = join(root, '.daemon', 'scratch', 'codex');
          mkdirSync(home, { recursive: true });
          return {
            executable: 'test-provider',
            env: { CODEX_HOME: home },
            args: [],
            scratchRoot: root,
            shipValidatorProtection: { kind: 'protected' as const, evidence: 'unit fixture: no child process runs' },
            teardown: async () => {},
          };
        },
      },
    }),
  };
}

export function succeeded(finalStructuredResult: unknown): InvokeResult {
  return { success: true, output: 'done', finalStructuredResult } as InvokeResult;
}
