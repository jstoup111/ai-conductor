// Covers: task:1, task:4, task:5, task:11, task:14
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ACCEPTED_WIDENINGS_PATH,
  AcceptedWideningDecisionStore,
  POLICY_DECISION_ACTOR,
  policyFindingIdentity,
} from '../../src/engine/accepted-widenings.js';
import type {
  AcceptedWideningDecisionStoreFilesystem,
  AcceptedWideningFeatureIdentity,
} from '../../src/engine/accepted-widenings.js';
import type { ConductStateLease } from '../../src/engine/conduct-state-lease.js';

const FEATURE: AcceptedWideningFeatureIdentity = {
  version: 1,
  repository: 'acme/conductor',
  feature: 'widening-authority',
};
const DECISION_INPUT = {
  criterion: 'NC.1',
  authority: 'accept' as const,
  rationale: 'The operator explicitly approved this visible expansion.',
  operator: 'operator@example.test',
  originalSource: {
    id: 'prd-source-1',
    snapshot: 'The reviewer found a visible behavior outside the accepted PRD.',
  },
  originalCaseId: 'prd-case-1',
};

const temporaryDirectories: string[] = [];

async function createProjectRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'accepted-widenings-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, {
        recursive: true,
        force: true,
      }),
    ),
  );
});

describe('accepted widening decision store', () => {
  it('distinguishes absent, malformed, unsupported, and foreign-feature state from valid authority', async () => {
    const projectRoot = await createProjectRoot();
    const path = join(projectRoot, ACCEPTED_WIDENINGS_PATH);
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE);

    await expect(store.read()).resolves.toEqual({ kind: 'absent' });

    await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
    await writeFile(path, '{ not json', 'utf8');
    await expect(store.read()).resolves.toEqual({ kind: 'malformed' });

    await writeFile(path, JSON.stringify({ version: 3, feature: FEATURE, decisions: [] }), 'utf8');
    await expect(store.read()).resolves.toEqual({ kind: 'unsupported', version: 3 });

    await writeFile(
      path,
      JSON.stringify({ version: 2, feature: { ...FEATURE, feature: 'other-feature' }, decisions: [] }),
      'utf8',
    );
    await expect(store.read()).resolves.toEqual({ kind: 'foreign-feature' });

    await writeFile(path, JSON.stringify({ version: 2, feature: FEATURE, decisions: [] }), 'utf8');

    const writer = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => 'decision-1',
    });
    await expect(writer.append(DECISION_INPUT)).resolves.toEqual({
      ok: true,
      decision: {
        id: 'decision-1',
        criterion: 'NC.1',
        authority: 'accept',
        rationale: DECISION_INPUT.rationale,
        operator: DECISION_INPUT.operator,
        originalSource: DECISION_INPUT.originalSource,
        originalCaseId: 'prd-case-1',
        revision: 1,
      },
    });
    await expect(store.read()).resolves.toEqual({
      kind: 'valid',
      state: {
        version: 2,
        feature: FEATURE,
        decisions: [
          {
            id: 'decision-1',
            criterion: 'NC.1',
            authority: 'accept',
            rationale: DECISION_INPUT.rationale,
            operator: DECISION_INPUT.operator,
            originalSource: DECISION_INPUT.originalSource,
            originalCaseId: 'prd-case-1',
            revision: 1,
          },
        ],
      },
    });
  });

  it('stamps decision identity and ordering, while retaining criterion-keyed authority', async () => {
    const projectRoot = await createProjectRoot();
    const identifiers = ['decision-1', 'decision-2'];
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });

    await store.append(DECISION_INPUT);
    await expect(
      store.append({
        criterion: 'S3.1',
        authority: 'refuse',
        rationale: 'This criterion still requires PRD approval.',
        operator: 'operator@example.test',
      }),
    ).resolves.toEqual({
      ok: true,
      decision: {
        id: 'decision-2',
        criterion: 'S3.1',
        authority: 'refuse',
        rationale: 'This criterion still requires PRD approval.',
        operator: 'operator@example.test',
        revision: 2,
      },
    });

    const state = await store.read();
    expect(state).toMatchObject({
      kind: 'valid',
      state: {
        decisions: [
          { id: 'decision-1', revision: 1, originalCaseId: 'prd-case-1' },
          { id: 'decision-2', revision: 2, criterion: 'S3.1' },
        ],
      },
    });
  });

  it('persists distinct automated acceptance and refusal rows with verified evidence after restart', async () => {
    const projectRoot = await createProjectRoot();
    const identifiers = ['policy-accept', 'policy-refuse'];
    const writer = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });
    const acceptance = {
      criterion: 'S1.1',
      authority: 'accept' as const,
      rationale: 'The approved local notice grants this complete behavior.',
      actor: 'policy' as const,
      operator: POLICY_DECISION_ACTOR,
      origin: 'explicit-policy' as const,
      finding: 'Display the approved local notice in the terminal.',
      evidence: {
        sourceId: 'approved-plan',
        revision: '9f2d7a',
        passage: 'The local notice may be displayed.',
        scope: 'terminal local notice only',
      },
    };
    const refusal = {
      ...acceptance,
      criterion: 'S1.2',
      authority: 'refuse' as const,
      rationale: 'The approved maximum is ten tasks and this finding requests twenty.',
      finding: 'Raise the task allowance from ten to twenty.',
      evidence: {
        ...acceptance.evidence,
        passage: 'The task allowance must not exceed 10.',
        scope: 'task allowance',
      },
    };

    await expect(writer.append(acceptance)).resolves.toMatchObject({
      ok: true,
      decision: {
        id: 'policy-accept',
        actor: 'policy',
        operator: POLICY_DECISION_ACTOR,
        origin: 'explicit-policy',
        findingId: policyFindingIdentity(acceptance.criterion, acceptance.finding),
        evidence: acceptance.evidence,
      },
    });
    await expect(writer.append(refusal)).resolves.toMatchObject({
      ok: true,
      decision: {
        id: 'policy-refuse',
        authority: 'refuse',
        actor: 'policy',
        evidence: refusal.evidence,
      },
    });

    const restarted = new AcceptedWideningDecisionStore(projectRoot, FEATURE);
    await expect(restarted.read()).resolves.toMatchObject({
      kind: 'valid',
      state: {
        decisions: [
          { id: 'policy-accept', actor: 'policy', authority: 'accept', evidence: acceptance.evidence },
          { id: 'policy-refuse', actor: 'policy', authority: 'refuse', evidence: refusal.evidence },
        ],
      },
    });
  });

  it('replays only the same policy finding and evidence revision', async () => {
    const projectRoot = await createProjectRoot();
    const identifiers = ['policy-1', 'policy-2', 'policy-3', 'policy-4'];
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });
    const policy = {
      criterion: 'S1.1',
      authority: 'accept' as const,
      rationale: 'The policy allows this local behavior.',
      actor: 'policy' as const,
      operator: POLICY_DECISION_ACTOR,
      origin: 'explicit-policy' as const,
      finding: 'Display an approved local notice.',
      evidence: { sourceId: 'plan', revision: 'a1', passage: 'Allowed.', scope: 'terminal' },
    };

    await expect(store.append(policy)).resolves.toMatchObject({ ok: true, decision: { id: 'policy-1' } });
    await expect(store.append(policy)).resolves.toMatchObject({ ok: true, decision: { id: 'policy-1' } });
    await expect(store.append({ ...policy, finding: 'Display a different local notice.' })).resolves.toMatchObject({
      ok: true,
      decision: { id: 'policy-2' },
    });
    await expect(store.append({ ...policy, evidence: { ...policy.evidence, revision: 'a2' } })).resolves.toMatchObject({
      ok: true,
      decision: { id: 'policy-3' },
    });
    await expect(store.append({ ...policy, authority: 'refuse' })).resolves.toMatchObject({
      ok: true,
      decision: { id: 'policy-4' },
    });
  });

  it('does not let an automatic replay displace an existing operator decision', async () => {
    const projectRoot = await createProjectRoot();
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, { newDecisionId: () => 'policy-replay' });
    const human = await store.append({
      criterion: 'S1.1',
      authority: 'refuse' as const,
      rationale: 'The operator declined this widening.',
      operator: 'operator',
    });
    if (!human.ok) throw new Error('expected a saved operator decision');

    await expect(
      store.append({
        criterion: 'S1.1',
        authority: 'accept' as const,
        rationale: 'The policy permits this widening.',
        actor: 'policy' as const,
        operator: POLICY_DECISION_ACTOR,
        origin: 'explicit-policy' as const,
        finding: 'Display an approved local notice.',
        evidence: { sourceId: 'plan', revision: 'a1', passage: 'Allowed.', scope: 'terminal' },
      }),
    ).resolves.toEqual({ ok: true, decision: human.decision });
    await expect(store.read()).resolves.toMatchObject({
      kind: 'valid',
      state: { decisions: [{ id: human.decision.id, authority: 'refuse' }] },
    });
  });

  it('records a policy decision bound to a different case instead of replaying the first', async () => {
    const projectRoot = await createProjectRoot();
    const identifiers = ['policy-1', 'policy-2', 'policy-3'];
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });
    const policy = {
      criterion: 'S1.1',
      authority: 'accept' as const,
      rationale: 'The policy allows this local behavior.',
      actor: 'policy' as const,
      operator: POLICY_DECISION_ACTOR,
      origin: 'explicit-policy' as const,
      finding: 'Display an approved local notice.',
      evidence: { sourceId: 'plan', revision: 'a1', passage: 'Allowed.', scope: 'terminal' },
    };
    const firstCase = {
      ...policy,
      originalCaseId: 'case-1',
      originalSource: { id: 'prd-source-1', snapshot: 'First reviewed finding.' },
    };
    const secondCase = {
      ...policy,
      originalCaseId: 'case-2',
      originalSource: { id: 'prd-source-2', snapshot: 'Second reviewed finding.' },
    };

    await expect(store.append(firstCase)).resolves.toMatchObject({ ok: true, decision: { id: 'policy-1' } });
    await expect(store.append(secondCase)).resolves.toMatchObject({
      ok: true,
      decision: { id: 'policy-2', originalCaseId: 'case-2' },
    });
    await expect(store.append(policy)).resolves.toMatchObject({ ok: true, decision: { id: 'policy-3' } });
    await expect(store.append(secondCase)).resolves.toMatchObject({ ok: true, decision: { id: 'policy-2' } });

    await expect(new AcceptedWideningDecisionStore(projectRoot, FEATURE).read()).resolves.toMatchObject({
      kind: 'valid',
      state: { decisions: [{ id: 'policy-1' }, { id: 'policy-2' }, { id: 'policy-3' }] },
    });
  });

  it('preserves legacy human rows and rejects a forged or incomplete policy identity', async () => {
    const projectRoot = await createProjectRoot();
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => 'decision-1',
    });

    await expect(store.append(DECISION_INPUT)).resolves.toMatchObject({
      ok: true,
      decision: { id: 'decision-1', operator: DECISION_INPUT.operator },
    });
    await expect(
      store.append({
        ...DECISION_INPUT,
        operator: POLICY_DECISION_ACTOR,
      }),
    ).resolves.toEqual({ ok: false, reason: 'invalid-decision' });
    await expect(
      store.append({
        criterion: 'S1.1',
        authority: 'accept',
        rationale: 'Approved.',
        actor: 'policy',
        operator: POLICY_DECISION_ACTOR,
        origin: 'explicit-policy',
        finding: 'A local notice.',
        evidence: { sourceId: 'plan', revision: 'abc', passage: 'Allowed.', scope: 'terminal' },
        legacyRow: { summary: 'forged legacy attribution' },
      }),
    ).resolves.toEqual({ ok: false, reason: 'invalid-decision' });
    await expect(
      store.append({
        criterion: 'S1.1',
        authority: 'accept',
        rationale: 'Approved.',
        actor: 'policy',
        operator: POLICY_DECISION_ACTOR,
        origin: 'explicit-policy',
        finding: 'A local notice.',
        evidence: { sourceId: 'plan', revision: 'abc', passage: '', scope: 'terminal' },
      }),
    ).resolves.toEqual({ ok: false, reason: 'invalid-decision' });

    const path = join(projectRoot, ACCEPTED_WIDENINGS_PATH);
    const saved = JSON.parse(await readFile(path, 'utf8')) as { decisions: Array<Record<string, unknown>> };
    saved.decisions[0] = {
      ...saved.decisions[0],
      actor: 'policy',
      operator: POLICY_DECISION_ACTOR,
      origin: 'explicit-policy',
      finding: 'A local notice.',
      findingId: 'forged',
      evidence: { sourceId: 'plan', revision: 'abc', passage: 'Allowed.', scope: 'terminal' },
    };
    await writeFile(path, JSON.stringify(saved), 'utf8');
    await expect(store.read()).resolves.toEqual({ kind: 'malformed' });

    saved.decisions[0] = {
      ...saved.decisions[0],
      actor: 'policy',
      operator: POLICY_DECISION_ACTOR,
      origin: 'explicit-policy',
      finding: 'A local notice.',
      findingId: policyFindingIdentity('NC.1', 'A local notice.'),
      evidence: { sourceId: 'plan', revision: 'abc', passage: 'Allowed.', scope: 'terminal' },
      legacyRow: { summary: 'forged legacy attribution' },
    };
    await writeFile(path, JSON.stringify(saved), 'utf8');
    await expect(store.read()).resolves.toEqual({ kind: 'malformed' });
  });

  it('rejects reversals that target a foreign case or stale decision revision', async () => {
    const projectRoot = await createProjectRoot();
    const identifiers = ['decision-1', 'decision-2', 'decision-3'];
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });
    const acceptedOffer = {
      ...DECISION_INPUT,
      offerEntryId: 'offer-nc-1',
    };

    await expect(store.append(acceptedOffer)).resolves.toMatchObject({
      ok: true,
      decision: { id: 'decision-1', revision: 1 },
    });
    await expect(
      store.append({
        ...DECISION_INPUT,
        authority: 'refuse',
        offerEntryId: 'offer-nc-1-foreign-reversal',
        originalCaseId: 'prd-case-2',
        supersedes: { id: 'decision-1', revision: 1 },
      }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      store.append({
        ...DECISION_INPUT,
        authority: 'refuse',
        offerEntryId: 'offer-nc-1-stale-reversal',
        supersedes: { id: 'decision-1', revision: 2 },
      }),
    ).resolves.toMatchObject({ ok: false });

    await expect(store.read()).resolves.toMatchObject({
      kind: 'valid',
      state: {
        decisions: [
          {
            id: 'decision-1',
            authority: 'accept',
            originalCaseId: 'prd-case-1',
            revision: 1,
          },
        ],
      },
    });
    const state = await store.read();
    if (state.kind === 'valid') {
      expect(state.state.decisions).toHaveLength(1);
    }
  });

  it('keeps a newer refusal effective when an earlier accepted offer entry is replayed', async () => {
    const projectRoot = await createProjectRoot();
    const identifiers = ['decision-1', 'decision-2', 'decision-3'];
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });
    const acceptedOffer = {
      ...DECISION_INPUT,
      offerEntryId: 'offer-nc-1',
    };

    await store.append(acceptedOffer);
    await store.append({
      ...DECISION_INPUT,
      authority: 'refuse',
      rationale: 'The operator explicitly reversed the earlier acceptance.',
      offerEntryId: 'offer-nc-1-reversal',
      supersedes: { id: 'decision-1', revision: 1 },
    });
    await store.append(acceptedOffer);

    const state = await store.read();
    expect(state).toMatchObject({
      kind: 'valid',
      state: {
        decisions: [
          {
            id: 'decision-1',
            authority: 'accept',
            offerEntryId: 'offer-nc-1',
            revision: 1,
          },
          {
            id: 'decision-2',
            authority: 'refuse',
            offerEntryId: 'offer-nc-1-reversal',
            supersedes: { id: 'decision-1', revision: 1 },
            revision: 2,
          },
        ],
      },
    });
    if (state.kind === 'valid') {
      expect(state.state.decisions).toHaveLength(2);
    }
  });

  it('permits an immediate same-case reversal to reuse its rendered offer id', async () => {
    const projectRoot = await createProjectRoot();
    const identifiers = ['decision-1', 'decision-2'];
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });

    await store.append({ ...DECISION_INPUT, offerEntryId: 'offer-nc-1' });
    await expect(
      store.append({
        ...DECISION_INPUT,
        authority: 'refuse',
        rationale: 'The operator explicitly reversed the earlier acceptance.',
        offerEntryId: 'offer-nc-1',
        supersedes: { id: 'decision-1', revision: 1 },
      }),
    ).resolves.toMatchObject({
      ok: true,
      decision: { id: 'decision-2', offerEntryId: 'offer-nc-1', supersedes: { id: 'decision-1', revision: 1 } },
    });
  });

  it('treats a same-authority revision of the latest decision as inert', async () => {
    const projectRoot = await createProjectRoot();
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => 'decision-1',
    });
    const refusedOffer = {
      ...DECISION_INPUT,
      authority: 'refuse' as const,
      rationale: 'The operator declined this expansion.',
      offerEntryId: 'offer-nc-1',
    };

    const first = await store.append(refusedOffer);
    await expect(
      store.append({
        ...refusedOffer,
        rationale: 'The operator re-affirmed the existing refusal.',
        supersedes: { id: 'decision-1', revision: 1 },
      }),
    ).resolves.toEqual(first);

    const state = await store.read();
    expect(state).toMatchObject({
      kind: 'valid',
      state: { decisions: [{ id: 'decision-1', authority: 'refuse', revision: 1 }] },
    });
    if (state.kind === 'valid') expect(state.state.decisions).toHaveLength(1);
  });

  it('rejects a same-authority revision that names a superseded decision', async () => {
    const projectRoot = await createProjectRoot();
    const path = join(projectRoot, ACCEPTED_WIDENINGS_PATH);
    const identifiers = ['decision-1', 'decision-2'];
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      newDecisionId: () => identifiers.shift()!,
    });
    const acceptedOffer = { ...DECISION_INPUT, offerEntryId: 'offer-nc-1' };

    await store.append(acceptedOffer);
    await store.append({
      ...acceptedOffer,
      authority: 'refuse',
      rationale: 'The operator explicitly reversed the earlier acceptance.',
      offerEntryId: 'offer-nc-1-reversal',
      supersedes: { id: 'decision-1', revision: 1 },
    });
    const before = await store.read();
    const serializedBefore = await readFile(path, 'utf8');

    await expect(
      store.append({
        ...acceptedOffer,
        authority: 'accept',
        rationale: 'The operator re-affirmed the superseded acceptance.',
        offerEntryId: 'offer-nc-1-reaffirmation',
        supersedes: { id: 'decision-1', revision: 1 },
      }),
    ).resolves.toEqual({ ok: false, reason: 'invalid-decision' });
    await expect(store.read()).resolves.toEqual(before);
    await expect(readFile(path, 'utf8')).resolves.toBe(serializedBefore);
  });

  it.each([
    ['missing operator identity', { ...DECISION_INPUT, operator: '  ' }],
    ['missing rationale', { ...DECISION_INPUT, rationale: '' }],
    ['a malformed authority word', { ...DECISION_INPUT, authority: 'approve' }],
    [
      'an incomplete original source reference',
      { ...DECISION_INPUT, originalSource: { id: 'prd-source-1', snapshot: '' } },
    ],
  ])('refuses %s before writing authority', async (_description, input) => {
    const projectRoot = await createProjectRoot();
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE);

    await expect(store.append(input)).resolves.toEqual({ ok: false, reason: 'invalid-decision' });
    await expect(store.read()).resolves.toEqual({ kind: 'absent' });
  });

  it('does not replace the last valid record when its atomic write fails', async () => {
    const projectRoot = await createProjectRoot();
    const path = join(projectRoot, ACCEPTED_WIDENINGS_PATH);
    const original = JSON.stringify({ version: 2, feature: FEATURE, decisions: [] });
    await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
    await writeFile(path, original, 'utf8');
    const filesystem: AcceptedWideningDecisionStoreFilesystem = {
      readFile: (file) => readFile(file, 'utf8'),
      mkdir: async (directory) => {
        await mkdir(directory, { recursive: true });
      },
      writeFile: async (file, contents) => {
        await writeFile(file, contents, 'utf8');
      },
      rename: async () => {
        throw new Error('rename failed');
      },
      rm: async (file) => {
        await rm(file, { force: true });
      },
    };
    const store = new AcceptedWideningDecisionStore(projectRoot, FEATURE, {
      filesystem,
      newDecisionId: () => 'decision-1',
    });

    await expect(store.append(DECISION_INPUT)).resolves.toEqual({ ok: false, reason: 'atomic-replace-failed' });
    await expect(readFile(path, 'utf8')).resolves.toBe(original);
  });

  it('returns a decision-store lease failure without reading it as absent', async () => {
    const projectRoot = await createProjectRoot();
    const lock: ConductStateLease = {
      acquire: async () => ({ ok: false, kind: 'timeout', message: 'decision state is busy' }),
    };

    await expect(new AcceptedWideningDecisionStore(projectRoot, FEATURE, { lock }).read()).resolves.toEqual({
      kind: 'lease-failed',
      reason: 'lock-timeout',
    });
  });
});
