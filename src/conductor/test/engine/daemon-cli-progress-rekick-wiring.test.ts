// Covers: task:2, task:8
// ─────────────────────────────────────────────────────────────────────────────
// Test: daemon-cli wires the REAL progress-gated cross-dispatch re-kick
// (T8/T9/T10, daemon-halts-a-build-that-is-making-forward-progre) into the
// production runDaemon deps object.
//
// `DaemonDeps.isProgressReKickEligible` / `progressReKickDispatchCeiling` are
// optional and consulted in `pickEligible` (daemon.ts) — that logic is fully
// unit-tested in daemon-pick-eligible.test.ts against hand-injected stub
// predicates. That coverage proves NOTHING about the real daemon unless
// `daemon-cli.ts` actually constructs a predicate from `readLastResolvedCount`
// (task-evidence.ts) vs the live resolved-task count and threads it — plus
// `build_progress_halt.dispatch_ceiling` from config — into the deps object
// passed to `runDaemon`. Before this change, none of T8-T10 was reachable
// from the real entrypoint: a parked-but-progressing build stayed parked
// exactly as before the feature, despite full unit coverage at the
// daemon.ts/pickEligible level.
//
// `buildProgressReKickDeps` is extracted to a small, named, exported function
// so this wiring is testable against real fs fixtures rather than only a
// source-regex check.
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect, vi } from 'vitest';
import { readFile, mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildRetryableHaltDeps, runDaemonMode } from '../../src/daemon-cli.js';
import type { DaemonDeps } from '../../src/engine/daemon.js';
import { allInstalledProviderDiscoveryRunner } from './boot-test-helpers.js';

const renameFailure = vi.hoisted(() => ({ error: undefined as Error | undefined }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      const error = renameFailure.error;
      if (error) {
        renameFailure.error = undefined;
        throw error;
      }
      return actual.rename(...args);
    },
  };
});

describe('T14 — daemon-cli wires the real progress-gated re-kick predicate into runDaemon deps', () => {
  // Covers: task:4, task:rem-prd-audit-5
  it('reports a missing recovery attempt, retains the halt, and spends no build attempts across repeated evaluation', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'verified-rebase-recovery-wiring-'));
    const worktreeBase = join(projectRoot, '.worktrees');
    const slug = 'recovery';
    const pipeline = join(worktreeBase, slug, '.pipeline');
    const logs: string[] = [];
    const originalConsoleLog = console.log;
    let buildAttempts = 0;
    try {
      console.log = ((...args: unknown[]) => logs.push(args.map(String).join(' '))) as typeof console.log;
      await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
      await writeFile(join(projectRoot, '.ai-conductor', 'config.yml'), '');
      await mkdir(pipeline, { recursive: true });
      await writeFile(join(pipeline, 'HALT'), 'completed rebase requires verification\n');
      await writeFile(join(pipeline, 'HALT.class'), 'rebase-recovery\n');
      let captured: DaemonDeps | undefined;
      await runDaemonMode({
        projectRoot,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        providerDiscoveryRunner: allInstalledProviderDiscoveryRunner(),
        runHaltClassMigration: async () => worktreeBase,
        workSource: {
          discover: async () => {
            buildAttempts += 1;
            return [];
          },
        },
        watch: false,
        runDaemon: async (deps) => {
          captured = deps;
          return { processed: [], stoppedReason: 'backlog_drained' };
        },
      });

      await captured!.reconcileVerifiedRebaseRecoveries!();
      await captured!.reconcileVerifiedRebaseRecoveries!();
      expect(logs.filter((line) => line.includes('verified-rebase recovery: retained'))).toEqual([
        expect.stringContaining('rebase recovery attempt evidence is missing or invalid'),
        expect.stringContaining('rebase recovery attempt evidence is missing or invalid'),
      ]);
      // The recovery hook is only allowed to make a verified feature eligible;
      // absent evidence must retain it rather than run the scheduler again.
      expect(buildAttempts).toBe(0);
      await expect(readFile(join(pipeline, 'HALT'), 'utf8')).resolves.toContain(
        'completed rebase requires verification',
      );
      await expect(readFile(join(pipeline, 'HALT.class'), 'utf8')).resolves.toBe('rebase-recovery\n');
    } finally {
      console.log = originalConsoleLog;
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  // Covers: task:rem-as-built-rem-as-built-14
  it('reconciles an interrupted clear before the daemon receives its first dispatch decision', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'verified-rebase-startup-reconcile-'));
    const worktreeBase = join(projectRoot, '.worktrees');
    const slug = 'recovery';
    const pipeline = join(worktreeBase, slug, '.pipeline');
    try {
      await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
      await writeFile(join(projectRoot, '.ai-conductor', 'config.yml'), '');
      await mkdir(pipeline, { recursive: true });
      await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-crashed'), 'rebase-recovery\n');
      await writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-crashed'), 'startup-generation\n');
      await writeFile(
        join(pipeline, 'HALT.verified-rebase-clear-crashed'),
        'replacement halt\nRebase recovery generation: startup-generation\n',
      );

      await runDaemonMode({
        projectRoot,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        providerDiscoveryRunner: allInstalledProviderDiscoveryRunner(),
        runHaltClassMigration: async () => worktreeBase,
        workSource: { discover: async () => [] },
        watch: false,
        runDaemon: async () => {
          await expect(readFile(join(pipeline, 'HALT'), 'utf8')).resolves.toBe(
            'replacement halt\nRebase recovery generation: startup-generation\n',
          );
          await expect(readFile(join(pipeline, 'HALT.class'), 'utf8')).resolves.toBe('rebase-recovery\n');
          return { processed: [], stoppedReason: 'backlog_drained' };
        },
      });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('runDaemon deps use the production halt classifier, even when progress re-kicks are disabled', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'retryable-halt-class-wiring-'));
    const worktreeBase = join(projectRoot, '.worktrees');
    try {
      await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
      await writeFile(join(projectRoot, '.ai-conductor', 'config.yml'), 'build_progress_halt:\n  enabled: false\n');
      for (const [slug, haltClass] of [
        ['mechanical-halt', 'mechanical'],
        ['human-halt', 'needs-human'],
      ] as const) {
        const pipeline = join(worktreeBase, slug, '.pipeline');
        await mkdir(pipeline, { recursive: true });
        await writeFile(join(pipeline, 'HALT.class'), `${haltClass}\n`);
      }

      const retryable = buildRetryableHaltDeps(worktreeBase, undefined);
      const retryableFactory = vi.fn(() => retryable);
      let captured: DaemonDeps | undefined;
      await runDaemonMode({
        projectRoot,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        providerDiscoveryRunner: allInstalledProviderDiscoveryRunner(),
        runHaltClassMigration: async () => worktreeBase,
        workSource: { discover: async () => [] },
        watch: false,
        buildRetryableHaltDeps: retryableFactory,
        runDaemon: async (deps) => {
          captured = deps;
          return { processed: [], stoppedReason: 'backlog_drained' };
        },
      });

      expect(captured).toBeDefined();
      expect(captured!.isProgressReKickEligible).toBeUndefined();
      expect(await captured!.readHaltClass!('mechanical-halt')).toBe('mechanical');
      expect(await captured!.readHaltClass!('human-halt')).toBe('needs-human');
      expect(captured!.clearRetryableHalt).toBeTypeOf('function');
      expect(captured!.isFreshRetryableHalt).toBeTypeOf('function');
      expect(captured!.stampDispatchBaseline).toBeTypeOf('function');
      expect(captured!.clearRetryableHalt).toBe(retryable.clearRetryableHalt);
      expect(captured!.isFreshRetryableHalt).toBe(retryable.isFreshRetryableHalt);
      expect(captured!.stampDispatchBaseline).toBe(retryable.stampDispatchBaseline);
      expect(retryableFactory).toHaveBeenCalledOnce();
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('the progress re-kick predicate retains a human-classified halt before comparing task progress', async () => {
    const worktreeBase = await mkdtemp(join(tmpdir(), 'progress-rekick-human-halt-'));
    try {
      const slug = 'human-halt';
      const pipeline = join(worktreeBase, slug, '.pipeline');
      await mkdir(pipeline, { recursive: true });
      await writeFile(join(pipeline, 'HALT.class'), 'needs-human\n');
      await writeFile(
        join(pipeline, 'task-evidence.json'),
        JSON.stringify({ evidenceStamps: {}, noEvidenceAttempts: 0, migrationGrandfather: [], lastResolvedCount: 0 }),
      );
      await writeFile(
        join(pipeline, 'task-status.json'),
        JSON.stringify({ tasks: [{ id: 'T1', status: 'completed' }] }),
      );

      const deps = (await import('../../src/daemon-cli.js')).buildProgressReKickDeps(
        { build_progress_halt: { enabled: true } } as any,
        worktreeBase,
      );
      expect(await deps.isProgressReKickEligible!(slug)).toBe(false);
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('enabled=true: reports eligible for a slug whose live resolved count exceeds the sidecar lastResolvedCount', async () => {
    const { buildProgressReKickDeps } = await import('../../src/daemon-cli.js');

    const worktreeBase = await mkdtemp(join(tmpdir(), 'progress-rekick-wiring-'));
    try {
      const slug = 'progressing-spec';
      const slugRoot = join(worktreeBase, slug);
      await mkdir(join(slugRoot, '.pipeline'), { recursive: true });
      await writeFile(
        join(slugRoot, '.pipeline', 'task-evidence.json'),
        JSON.stringify({ evidenceStamps: {}, noEvidenceAttempts: 0, migrationGrandfather: [], lastResolvedCount: 1 }),
      );
      await writeFile(
        join(slugRoot, '.pipeline', 'task-status.json'),
        JSON.stringify({
          tasks: [
            { id: 'T1', status: 'completed' },
            { id: 'T2', status: 'completed' },
          ],
        }),
      );

      const deps = buildProgressReKickDeps(
        { build_progress_halt: { enabled: true, dispatch_ceiling: 7 } } as any,
        worktreeBase,
      );

      expect(deps.progressReKickDispatchCeiling).toBe(7);
      expect(deps.isProgressReKickEligible).toBeTypeOf('function');
      expect(await deps.isProgressReKickEligible!(slug)).toBe(true);
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('enabled=true: reports NOT eligible when the live resolved count has not advanced', async () => {
    const { buildProgressReKickDeps } = await import('../../src/daemon-cli.js');

    const worktreeBase = await mkdtemp(join(tmpdir(), 'progress-rekick-wiring-'));
    try {
      const slug = 'stalled-spec';
      const slugRoot = join(worktreeBase, slug);
      await mkdir(join(slugRoot, '.pipeline'), { recursive: true });
      await writeFile(
        join(slugRoot, '.pipeline', 'task-evidence.json'),
        JSON.stringify({ evidenceStamps: {}, noEvidenceAttempts: 0, migrationGrandfather: [], lastResolvedCount: 2 }),
      );
      await writeFile(
        join(slugRoot, '.pipeline', 'task-status.json'),
        JSON.stringify({
          tasks: [
            { id: 'T1', status: 'completed' },
            { id: 'T2', status: 'completed' },
          ],
        }),
      );

      const deps = buildProgressReKickDeps(
        { build_progress_halt: { enabled: true, dispatch_ceiling: 7 } } as any,
        worktreeBase,
      );

      expect(await deps.isProgressReKickEligible!(slug)).toBe(false);
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('enabled=false: the predicate is absent entirely (verified end-to-end inert, not vacuously true/false)', async () => {
    const { buildProgressReKickDeps } = await import('../../src/daemon-cli.js');

    const worktreeBase = await mkdtemp(join(tmpdir(), 'progress-rekick-wiring-'));
    try {
      const slug = 'progressing-spec-disabled';
      const slugRoot = join(worktreeBase, slug);
      await mkdir(join(slugRoot, '.pipeline'), { recursive: true });
      await writeFile(
        join(slugRoot, '.pipeline', 'task-evidence.json'),
        JSON.stringify({ evidenceStamps: {}, noEvidenceAttempts: 0, migrationGrandfather: [], lastResolvedCount: 0 }),
      );
      await writeFile(
        join(slugRoot, '.pipeline', 'task-status.json'),
        JSON.stringify({ tasks: [{ id: 'T1', status: 'completed' }] }),
      );

      const deps = buildProgressReKickDeps(
        { build_progress_halt: { enabled: false, dispatch_ceiling: 7 } } as any,
        worktreeBase,
      );

      // Real progress exists (0 -> 1) but the predicate must not be
      // constructed at all when disabled — end-to-end inert.
      expect(deps.isProgressReKickEligible).toBeUndefined();
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('threads dispatch_ceiling from config.build_progress_halt.dispatch_ceiling, defaulting when absent', async () => {
    const { buildProgressReKickDeps } = await import('../../src/daemon-cli.js');

    const worktreeBase = await mkdtemp(join(tmpdir(), 'progress-rekick-wiring-'));
    try {
      const withCeiling = buildProgressReKickDeps(
        { build_progress_halt: { enabled: true, dispatch_ceiling: 3 } } as any,
        worktreeBase,
      );
      expect(withCeiling.progressReKickDispatchCeiling).toBe(3);

      const withoutConfig = buildProgressReKickDeps(undefined, worktreeBase);
      expect(withoutConfig.progressReKickDispatchCeiling).toBe(20);
      expect(withoutConfig.isProgressReKickEligible).toBeUndefined();
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('buildRetryableHaltDeps clears and audits once, without overwriting HALT.cleared', async () => {
    const { buildRetryableHaltDeps } = await import('../../src/daemon-cli.js');
    const worktreeBase = await mkdtemp(join(tmpdir(), 'retryable-halt-wiring-'));
    try {
      const slug = 'retryable';
      const pipeline = join(worktreeBase, slug, '.pipeline');
      const haltBody = 'retry this prerequisite\n';
      const priorClear = 'operator scope decision\n';
      await mkdir(pipeline, { recursive: true });
      await writeFile(join(pipeline, 'HALT'), haltBody);
      await writeFile(join(pipeline, 'HALT.class'), 'mechanical\n');
      await writeFile(join(pipeline, 'HALT.cleared'), priorClear);

      const deps = buildRetryableHaltDeps(worktreeBase, undefined);
      await deps.clearRetryableHalt(slug);

      await expect(readFile(join(pipeline, 'HALT.rekicked'), 'utf-8')).resolves.toBe(haltBody);
      await expect(readFile(join(pipeline, 'HALT.cleared'), 'utf-8')).resolves.toBe(priorClear);
      const audit = await readFile(join(pipeline, 'audit-trail', 'events.jsonl'), 'utf-8');
      expect(audit.trim().split('\n')).toHaveLength(1);
      expect(JSON.parse(audit).cause).toBe('rekick');
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('buildRetryableHaltDeps does not audit when HALT races away before its marker clear', async () => {
    const { buildRetryableHaltDeps } = await import('../../src/daemon-cli.js');
    const worktreeBase = await mkdtemp(join(tmpdir(), 'retryable-halt-race-'));
    try {
      const slug = 'retryable';
      const pipeline = join(worktreeBase, slug, '.pipeline');
      await mkdir(pipeline, { recursive: true });
      // This represents a competing clear removing HALT after eligibility was
      // checked but before the dispatch-boundary marker clear reads it.
      await writeFile(join(pipeline, 'HALT'), 'mechanical prerequisite\n');
      await writeFile(join(pipeline, 'HALT.class'), 'mechanical\n');
      await rm(join(pipeline, 'HALT'));

      const deps = buildRetryableHaltDeps(worktreeBase, undefined);
      await deps.clearRetryableHalt(slug);

      await expect(readFile(join(pipeline, 'HALT.rekicked'), 'utf-8')).rejects.toThrow();
      await expect(readFile(join(pipeline, 'REKICK'), 'utf-8')).rejects.toThrow();
      await expect(readFile(join(pipeline, 'audit-trail', 'events.jsonl'), 'utf-8')).rejects.toThrow();
      await expect(readFile(join(pipeline, 'HALT.class'), 'utf-8')).resolves.toBe('mechanical\n');
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('buildRetryableHaltDeps rejects a non-absence marker-clear failure without auditing', async () => {
    const { buildRetryableHaltDeps } = await import('../../src/daemon-cli.js');
    const worktreeBase = await mkdtemp(join(tmpdir(), 'retryable-halt-clear-failure-'));
    const slug = 'retryable';
    const pipeline = join(worktreeBase, slug, '.pipeline');
    const haltBody = 'mechanical prerequisite\n';
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    renameFailure.error = error;
    try {
      await mkdir(pipeline, { recursive: true });
      await writeFile(join(pipeline, 'HALT'), haltBody, 'utf-8');
      await writeFile(join(pipeline, 'HALT.class'), 'mechanical\n', 'utf-8');

      const deps = buildRetryableHaltDeps(worktreeBase, undefined);
      await expect(deps.clearRetryableHalt(slug)).rejects.toBe(error);

      await expect(readFile(join(pipeline, 'HALT'), 'utf-8')).resolves.toBe(haltBody);
      await expect(readFile(join(pipeline, 'HALT.rekicked'), 'utf-8')).rejects.toThrow();
      await expect(readFile(join(pipeline, 'REKICK'), 'utf-8')).rejects.toThrow();
      await expect(readFile(join(pipeline, 'audit-trail', 'events.jsonl'), 'utf-8')).rejects.toThrow();
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });

  it('buildRetryableHaltDeps judges only distinct retryable live HALTs and is present while progress is disabled', async () => {
    const { buildProgressReKickDeps, buildRetryableHaltDeps } = await import('../../src/daemon-cli.js');
    const worktreeBase = await mkdtemp(join(tmpdir(), 'retryable-halt-wiring-'));
    try {
      const slug = 'retryable';
      const pipeline = join(worktreeBase, slug, '.pipeline');
      await mkdir(pipeline, { recursive: true });
      await writeFile(join(pipeline, 'HALT'), 'first\n');
      await writeFile(join(pipeline, 'HALT.class'), 'mechanical\n');
      const deps = buildRetryableHaltDeps(worktreeBase, undefined);

      expect(await deps.isFreshRetryableHalt(slug)).toBe(true);
      await writeFile(join(pipeline, 'HALT.rekicked'), 'first\n');
      expect(await deps.isFreshRetryableHalt(slug)).toBe(false);
      await writeFile(join(pipeline, 'HALT.rekicked'), 'different\n');
      expect(await deps.isFreshRetryableHalt(slug)).toBe(true);
      await rm(join(pipeline, 'HALT.rekicked'));
      await mkdir(join(pipeline, 'HALT.rekicked'));
      expect(await deps.isFreshRetryableHalt(slug)).toBe(true);
      await rm(join(pipeline, 'HALT.rekicked'), { recursive: true });
      await writeFile(join(pipeline, 'HALT.class'), 'needs-human\n');
      expect(await deps.isFreshRetryableHalt(slug)).toBe(false);
      await writeFile(join(pipeline, 'HALT.class'), 'mechanical\n');
      await rm(join(pipeline, 'HALT'));
      expect(await deps.isFreshRetryableHalt(slug)).toBe(false);

      const progress = buildProgressReKickDeps({ build_progress_halt: { enabled: false } } as any, worktreeBase);
      expect(progress.isProgressReKickEligible).toBeUndefined();
      expect(deps.clearRetryableHalt).toBeTypeOf('function');
      expect(deps.stampDispatchBaseline).toBeTypeOf('function');
    } finally {
      await rm(worktreeBase, { recursive: true, force: true });
    }
  });
});
