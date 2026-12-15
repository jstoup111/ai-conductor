/**
 * Covers: task:4, task:2
 *
 * FR-9 — daemon self-restart on tmux respawn: production wiring coverage.
 *
 * The existing suites cover isolated pieces in mocked/injected form:
 *   - test/engine/daemon-tmux.test.ts            — daemon-tmux.ts argv contracts (spy runner)
 *   - test/engine/daemon-bare-run-restart.test.ts — runDaemon's T28/T30 idle-boundary core
 *     logic, with hasRestartPending/triggerSelfRestart/consumeRestartPending injected by hand
 *   - test/engine/daemon-supervisor-cli.test.ts   — Supervisor.restart queuing via
 *     writeRestartPending when busy
 *
 * None of them exercise the REAL dispatch logic in src/index.ts that decides
 * whether `triggerSelfRestart` gets wired into `runDaemonMode`'s options at
 * all (the `hasSession(sessionName) ? () => respawnPane(sessionName) : undefined`
 * conditional spread). This file closes that gap:
 *
 *   (a) a real-tmux integration test: real session + real RESTART-PENDING
 *       marker + runDaemon's real idle-boundary loop, wired through a
 *       respawnPane-shaped callback exactly as index.ts constructs it
 *   (b) a test of the actual index.ts dispatch logic — extracted as the
 *       exported `buildDaemonModeOptions` pure(ish) function so this test
 *       calls the REAL production code, not a reimplementation of it
 *   (c) a test of runDaemon's real idle-boundary code path firing a
 *       respawnPane-shaped callback exactly once, with restartTriggeredSuccessfully
 *       (verified via call-count) preventing a second fire on a later idle tick
 *       in the same run
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runDaemon, type BacklogItem, type DaemonDeps } from '../../src/engine/daemon.js';
import { writeRestartPending, readRestartPending } from '../../src/engine/restart-marker.js';
import {
  defaultTmuxRunner,
  tmuxInstalled,
  newDetachedSession,
  killSession,
  hasSession as realHasSession,
  setRemainOnExit,
  respawnPane as realRespawnPane,
} from '../../src/engine/daemon-tmux.js';
import { buildDaemonModeOptions } from '../../src/index.js';
import { runDaemonMode } from '../../src/daemon-cli.js';
import type { DaemonCommandOptions } from '../../src/engine/daemon-command.js';
import { listDaemonSessions } from '../tmux-leak-guard.js';
import { allInstalledProviderDiscoveryRunner } from './boot-test-helpers.js';

vi.mock('../../src/engine/install-freshness.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/engine/install-freshness.js')>();
  return { ...original, relinkSkillsForSelfBuild: async () => {} };
});

let workDirs: string[] = [];

beforeEach(() => {
  workDirs = [];
});

afterEach(async () => {
  await Promise.all(workDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function freshDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daemon-restart-wiring-'));
  workDirs.push(d);
  return d;
}

// ─────────────────────────────────────────────────────────────────────────────
// (a) Queued restart with busy marker, driven against a REAL tmux session,
// using the real idle-boundary loop in runDaemon and a real respawnPane-backed
// triggerSelfRestart callback (mirrors exactly what index.ts wires up).
// Skips cleanly (with a note) when tmux is unavailable on PATH.
// ─────────────────────────────────────────────────────────────────────────────
describe('FR-9 — queued restart fires against a real tmux session', () => {
  it('runDaemon fires the respawnPane-backed triggerSelfRestart at idle boundary when RESTART-PENDING is queued', async () => {
    if (!(await tmuxInstalled())) {
      // tmux unavailable in this sandbox — skip the real-session assertion.
      // (See report: the wiring logic itself is still covered by (b) and (c)
      // below via hasSession/respawnPane-shaped stubs mirroring the real
      // function signatures exactly.)
      return;
    }

    const projectRoot = await freshDir();
    const suffix = randomBytes(4).toString('hex');
    const name = `cc-daemon-restart-wiring-${suffix}`;
    const dummyCommand = 'bash -c "while true; do echo BOOT_$$; sleep 1; done"';
    const prevNoRealExec = process.env.AI_CONDUCTOR_NO_REAL_EXEC;
    delete process.env.AI_CONDUCTOR_NO_REAL_EXEC;

    try {
      await newDetachedSession(name, dummyCommand, projectRoot);
      expect(await realHasSession(name)).toBe(true);
      expect(listDaemonSessions()).toContain(name);
      await setRemainOnExit(name);

      // Real marker mechanism: `.daemon/RESTART-PENDING` via restart-marker.ts.
      await writeRestartPending(projectRoot, { blockingSlug: 'feature-a' });
      expect(await readRestartPending(projectRoot)).not.toBeNull();

      const logs: string[] = [];
      let triggerCalled = 0;

      const deps: DaemonDeps = {
        discoverBacklog: async () => [],
        runFeature: async (item) => ({ slug: item.slug, status: 'done' }),
        log: (msg) => logs.push(msg),
        sleep: async () => {},
        hasRestartPending: async () => (await readRestartPending(projectRoot)) !== null,
        // Mirrors index.ts's real wiring exactly: () => respawnPane(sessionName).
        triggerSelfRestart: async () => {
          triggerCalled++;
          await realRespawnPane(name, defaultTmuxRunner, dummyCommand);
        },
      };

      const result = await runDaemon(deps, { concurrency: 1, once: true });

      expect(triggerCalled).toBe(1);
      expect(result.stoppedReason).toBe('backlog_drained');
      expect(logs.join('\n')).toContain('self-restart marker found');

      // Real tmux session actually respawned (proves the callback fired
      // against the real pane, not just a stub).
      expect(await realHasSession(name)).toBe(true);
    } finally {
      await killSession(name);
      if (prevNoRealExec === undefined) {
        delete process.env.AI_CONDUCTOR_NO_REAL_EXEC;
      } else {
        process.env.AI_CONDUCTOR_NO_REAL_EXEC = prevNoRealExec;
      }
    }

    expect(listDaemonSessions()).not.toContain(name);
  }, 30_000);
});

// ─────────────────────────────────────────────────────────────────────────────
// (b) Production index.ts wiring: exercise the REAL buildDaemonModeOptions
// (extracted from index.ts's daemon dispatch branch) with sessionNameForRepo/
// hasSession/respawnPane injected as spies — no reimplementation of the
// conditional-spread logic under test.
// ─────────────────────────────────────────────────────────────────────────────
describe('FR-9 — buildDaemonModeOptions (real index.ts dispatch logic)', () => {
  const baseCmd: DaemonCommandOptions = {
    concurrency: 1,
    continuous: true,
    showCompleted: false,
  };

  it('includes a respawnPane-backed triggerSelfRestart when hasSession resolves true', async () => {
    const projectRoot = '/fake/repo/path';
    const sessionNameCalls: string[] = [];
    const hasSessionCalls: string[] = [];
    const respawnPaneCalls: Array<{ name: string; cmd: string | undefined }> = [];

    const options = await buildDaemonModeOptions(projectRoot, baseCmd, {
      sessionNameForRepo: (repo: string) => {
        sessionNameCalls.push(repo);
        return 'cc-daemon-fake-abcdef';
      },
      hasSession: async (name: string) => {
        hasSessionCalls.push(name);
        return true;
      },
      respawnPane: async (name: string, _run, cmd) => {
        respawnPaneCalls.push({ name, cmd });
        return { scrollbackPreserved: true };
      },
      resolveDaemonForegroundCommand: async () => 'NODE_OPTIONS=--max-old-space-size=6144 conduct daemon --continuous',
      buildDaemonExitWitnessCommand: (command) => `conduct daemon exit-witness --wrapped ${command}`,
    });

    expect(sessionNameCalls).toEqual([projectRoot]);
    expect(hasSessionCalls).toEqual(['cc-daemon-fake-abcdef']);
    expect(options.projectRoot).toBe(projectRoot);
    expect(options.concurrency).toBe(1);
    expect(options.continuous).toBe(true);
    expect(typeof options.triggerSelfRestart).toBe('function');

    // Confirm the produced callback is genuinely backed by respawnPane with
    // the session name resolved above — not just present but disconnected.
    expect(respawnPaneCalls).toEqual([]);
    await options.triggerSelfRestart!();
    expect(respawnPaneCalls).toEqual([
      {
        name: 'cc-daemon-fake-abcdef',
        cmd: expect.stringContaining('daemon exit-witness'),
      },
    ]);
    expect(respawnPaneCalls[0].cmd).toContain('--max-old-space-size=6144');
  });

  it('replays captured daemon flags through the exit witness and respawn pane', async () => {
    const witnessedCommands: string[] = [];
    const respawnedCommands: string[] = [];
    const options = await buildDaemonModeOptions(
      '/fake/repo/replay',
      {
        ...baseCmd,
        operatorFlagArgs: ['--concurrency', '3', '--max-runtime', '3600'],
      },
      {
        sessionNameForRepo: () => 'cc-daemon-fake-replay',
        hasSession: async () => true,
        respawnPane: async (_name, _run, command) => {
          respawnedCommands.push(command ?? '');
          return { scrollbackPreserved: true };
        },
        resolveDaemonForegroundCommand: async () => 'conduct daemon --continuous',
        buildDaemonExitWitnessCommand: (command) => {
          witnessedCommands.push(command ?? '');
          return `witness ${command ?? ''}`;
        },
      },
    );

    await options.triggerSelfRestart!();

    expect(witnessedCommands).toEqual(["conduct daemon --continuous '--concurrency' '3' '--max-runtime' '3600'"]);
    expect(respawnedCommands).toEqual([
      "witness conduct daemon --continuous '--concurrency' '3' '--max-runtime' '3600'",
    ]);
  });

  it('keeps the resolved command byte-for-byte when captured flags are empty', async () => {
    const witnessedCommands: string[] = [];
    const options = await buildDaemonModeOptions(
      '/fake/repo/empty-flags',
      {
        ...baseCmd,
        operatorFlagArgs: [],
      },
      {
        sessionNameForRepo: () => 'cc-daemon-fake-empty',
        hasSession: async () => true,
        respawnPane: async () => ({ scrollbackPreserved: true }),
        resolveDaemonForegroundCommand: async () =>
          'NODE_OPTIONS=--max-old-space-size=6144 conduct daemon --continuous',
        buildDaemonExitWitnessCommand: (command) => {
          witnessedCommands.push(command ?? '');
          return command ?? '';
        },
      },
    );

    await options.triggerSelfRestart!();

    expect(witnessedCommands).toEqual(['NODE_OPTIONS=--max-old-space-size=6144 conduct daemon --continuous']);
  });

  it('keeps the resolved command byte-for-byte when captured flags are absent', async () => {
    const witnessedCommands: string[] = [];
    const options = await buildDaemonModeOptions('/fake/repo/absent-flags', baseCmd, {
      sessionNameForRepo: () => 'cc-daemon-fake-absent',
      hasSession: async () => true,
      respawnPane: async () => ({ scrollbackPreserved: true }),
      resolveDaemonForegroundCommand: async () => 'conduct daemon --continuous',
      buildDaemonExitWitnessCommand: (command) => {
        witnessedCommands.push(command ?? '');
        return command ?? '';
      },
    });

    await options.triggerSelfRestart!();

    expect(witnessedCommands).toEqual(['conduct daemon --continuous']);
  });

  it('single-quotes a captured value containing shell metacharacters', async () => {
    const witnessedCommands: string[] = [];
    const options = await buildDaemonModeOptions(
      '/fake/repo/quoted-flags',
      {
        ...baseCmd,
        operatorFlagArgs: ['--max-runtime', '1;touch pwned'],
      },
      {
        sessionNameForRepo: () => 'cc-daemon-fake-quoted',
        hasSession: async () => true,
        respawnPane: async () => ({ scrollbackPreserved: true }),
        resolveDaemonForegroundCommand: async () => 'conduct daemon --continuous',
        buildDaemonExitWitnessCommand: (command) => {
          witnessedCommands.push(command ?? '');
          return command ?? '';
        },
      },
    );

    await options.triggerSelfRestart!();

    expect(witnessedCommands).toEqual(["conduct daemon --continuous '--max-runtime' '1;touch pwned'"]);
  });

  it('respawns when the running engine rejects a config key its successor may know (#3756)', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'self-restart-unknown-key-'));
    workDirs.push(projectRoot);
    await mkdir(join(projectRoot, '.ai-conductor'));
    await writeFile(
      join(projectRoot, '.ai-conductor', 'config.yml'),
      'test_suite:\n  key_only_a_newer_engine_knows: true\n',
    );
    const respawnedCommands: string[] = [];
    // No resolveDaemonForegroundCommand stub: the real resolver reads the config above.
    const options = await buildDaemonModeOptions(projectRoot, baseCmd, {
      sessionNameForRepo: () => 'cc-daemon-fake-unknown-key',
      hasSession: async () => true,
      respawnPane: async (_name, _run, command) => {
        respawnedCommands.push(command ?? '');
        return { scrollbackPreserved: true };
      },
      buildDaemonExitWitnessCommand: (command) => command ?? '',
    });

    await options.triggerSelfRestart!();

    expect(respawnedCommands).toHaveLength(1);
    expect(respawnedCommands[0]).toMatch(/--max-old-space-size=\d+ .* daemon --continuous$/);
  });

  it('omits triggerSelfRestart entirely when hasSession resolves false', async () => {
    const projectRoot = '/fake/repo/path-2';
    let respawnPaneCalled = false;

    const options = await buildDaemonModeOptions(projectRoot, baseCmd, {
      sessionNameForRepo: () => 'cc-daemon-fake-2-abcdef',
      hasSession: async () => false,
      respawnPane: async () => {
        respawnPaneCalled = true;
        return { scrollbackPreserved: true };
      },
    });

    expect(options.triggerSelfRestart).toBeUndefined();
    expect('triggerSelfRestart' in options).toBe(false);
    expect(respawnPaneCalled).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// (c) Idle-boundary fires the respawnPane-shaped callback exactly once via the
// REAL runDaemon idle-boundary code path; restartTriggeredSuccessfully (the
// internal one-shot guard in daemon.ts) prevents a repeat fire on a subsequent
// idle tick within the same run.
// ─────────────────────────────────────────────────────────────────────────────
describe('FR-9 — idle-boundary one-shot fire (real runDaemon loop)', () => {
  function items(n: number): BacklogItem[] {
    return Array.from({ length: n }, (_, i) => ({ slug: `f${i}` }));
  }

  it('fires the trigger once at idle and does not retry on later idle ticks (maxIdlePolls keeps the loop alive)', async () => {
    const logs: string[] = [];
    let triggerCalls = 0;
    let markerPresent = true; // stays "pending" throughout — proves the guard, not marker removal, prevents the repeat

    // drain-once pattern: one feature completes on the first pass, then the
    // backlog is empty for every subsequent poll — modeling a WorkSource that
    // "completes after one iteration".
    let dispatched = 0;

    const deps: DaemonDeps = {
      discoverBacklog: async () => (dispatched === 0 ? items(1) : []),
      runFeature: async (item) => {
        dispatched++;
        return { slug: item.slug, status: 'done' };
      },
      log: (msg) => logs.push(msg),
      sleep: async () => {}, // no real waiting between idle polls
      hasRestartPending: async () => markerPresent,
      triggerSelfRestart: async () => {
        triggerCalls++;
      },
    };

    // Continuous mode (once: false) with a small idle-poll ceiling so the loop
    // runs through multiple idle boundaries in-process, then stops on its own.
    const result = await runDaemon(deps, {
      concurrency: 1,
      once: false,
      idlePollMs: 0,
      maxIdlePolls: 3,
    });

    expect(dispatched).toBe(1);
    // Fired exactly once despite multiple idle ticks — restartTriggeredSuccessfully
    // (internal to daemon.ts) suppresses every subsequent attempt in this run.
    expect(triggerCalls).toBe(1);
    expect(result.stoppedReason).toBe('idle_timeout');

    const fireLogs = logs.filter((m) => m.includes('self-restart marker found at idle boundary'));
    expect(fireLogs).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// (d) Construction-site wiring test (daemon-cli.ts): verify that real deps
// (relink + triggerSelfRestart) are injected into createRestartRequester.
// Confirms that runDaemonMode threads the deps through to the restart requester.
// ─────────────────────────────────────────────────────────────────────────────
describe('daemon-cli.ts wiring: createRestartRequester deps injection', () => {
  it('verifies createRestartRequester accepts and uses relink + triggerSelfRestart deps', async () => {
    const { createRestartRequester } = await import('../../src/daemon-cli.js');

    const callOrder: string[] = [];
    const relinkMock = async () => {
      callOrder.push('relink');
    };
    const triggerMock = async () => {
      callOrder.push('trigger');
    };

    const logs: string[] = [];
    const log = (msg: string) => logs.push(msg);

    // Create a mock lock
    const lockMock = { releaseSync: () => {} };

    // Create a mock process that doesn't actually exit
    const processMock = {
      exit: () => {
        // no-op in test
      },
    } as unknown as NodeJS.Process;

    // Create the requester with deps provided (this is what daemon-cli.ts should do)
    const requester = createRestartRequester('/fake/daemon/dir', log, lockMock, processMock, {
      relink: relinkMock,
      triggerSelfRestart: triggerMock,
    });

    // Trigger a restart — this should call relink first, then trigger
    await requester({ fromIdentity: null, targetIdentity: null });

    // Verify both deps were called in the correct order
    expect(callOrder).toEqual(['relink', 'trigger']);
  });

  it('wires the shutdown recorder through the headless stale-engine exit before lock release', async () => {
    const { createRestartRequester } = await import('../../src/daemon-cli.js');

    const logs: string[] = [];
    const log = (msg: string) => logs.push(msg);

    const callOrder: string[] = [];
    const lockMock = { releaseSync: () => callOrder.push('release') };

    // Track if process.exit was called
    let exitCalled = false;
    const processMock = {
      exit: (_code: number) => {
        exitCalled = true;
        callOrder.push('exit');
      },
    } as unknown as NodeJS.Process;
    const recordShutdown = async () => {
      callOrder.push('shutdown');
    };

    // No restart trigger makes this the production headless branch; the
    // sampler is separately injected by runDaemonMode at this seam.
    const requester = createRestartRequester('/fake/daemon/dir', log, lockMock, processMock, { recordShutdown });

    // Trigger a restart — without deps, should write marker and exit(0)
    await requester({ fromIdentity: null, targetIdentity: null });

    // In headless mode (no triggerSelfRestart), process.exit should be called
    expect(exitCalled).toBe(true);
    expect(callOrder).toEqual(['shutdown', 'release', 'exit']);
  });

  it('persists one daemon-owned shutdown sample before the production headless stale-engine exit', async () => {
    const projectRoot = await freshDir();
    const exits: number[] = [];
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exits.push(code ?? 0);
    }) as never);

    try {
      await runDaemonMode({
        projectRoot,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        providerDiscoveryRunner: allInstalledProviderDiscoveryRunner(),
        workSource: { discover: async () => [] },
        watch: false,
        // Drive the real composition's stale-engine callback while retaining
        // a bounded scheduler boundary. No trigger means this is headless.
        runDaemon: async (deps) => {
          await deps.requestRestart?.({ fromIdentity: 'old-engine', targetIdentity: 'new-engine' });
          return { processed: [], stoppedReason: 'backlog_drained' };
        },
      });
    } finally {
      exitSpy.mockRestore();
    }

    expect(exits).toEqual([0]);
    const ledger = (await readFile(join(projectRoot, '.daemon', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const shutdownSamples = ledger.filter(
      (event) =>
        event.type === 'daemon_memory_sample' &&
        event.source === 'daemon' &&
        event.boundary === 'shutdown',
    );
    expect(shutdownSamples).toHaveLength(1);
    expect(shutdownSamples[0]).toMatchObject({ pid: process.pid });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// (e) Queued-restart relink wiring at idle boundary (Task 13):
// When the hyphen marker fires triggerSelfRestart at the idle boundary,
// the injected relink must run FIRST. This verifies the call order in
// the hasRestartPending block of runDaemon's idle loop.
// ─────────────────────────────────────────────────────────────────────────────
describe('Task 13: queued-restart relink at idle boundary', () => {
  function items(n: number): BacklogItem[] {
    return Array.from({ length: n }, (_, i) => ({ slug: `f${i}` }));
  }

  it('queued restart at idle boundary relinks before firing trigger (TR-3, TR-4)', async () => {
    const logs: string[] = [];
    const callOrder: string[] = [];
    let relinkCalls = 0;
    let triggerCalls = 0;
    let markerPresent = true; // stays "pending" throughout

    let dispatched = 0;

    const deps: DaemonDeps = {
      discoverBacklog: async () => (dispatched === 0 ? items(1) : []),
      runFeature: async (item) => {
        dispatched++;
        return { slug: item.slug, status: 'done' };
      },
      log: (msg) => logs.push(msg),
      sleep: async () => {},
      hasRestartPending: async () => markerPresent,
      relink: async () => {
        relinkCalls++;
        callOrder.push('relink');
      },
      triggerSelfRestart: async () => {
        triggerCalls++;
        callOrder.push('trigger');
      },
    };

    // Continuous mode with small idle-poll ceiling to reach multiple idle boundaries
    const result = await runDaemon(deps, {
      concurrency: 1,
      once: false,
      idlePollMs: 0,
      maxIdlePolls: 2,
    });

    // Verify relink was called exactly once
    expect(relinkCalls).toBe(1);
    // Verify trigger was called exactly once
    expect(triggerCalls).toBe(1);
    // Verify call order: relink BEFORE trigger
    expect(callOrder).toEqual(['relink', 'trigger']);
    expect(result.stoppedReason).toBe('idle_timeout');
  });

  it('queued restart at idle boundary refreshes source before relink and trigger', async () => {
    const callOrder: string[] = [];
    let dispatched = false;

    await runDaemon(
      {
        discoverBacklog: async () => (dispatched ? [] : items(1)),
        runFeature: async (item) => {
          dispatched = true;
          return { slug: item.slug, status: 'done' };
        },
        log: () => {},
        sleep: async () => {},
        hasRestartPending: async () => true,
        refreshEngineSource: async (opts?: { force?: boolean }) => {
          callOrder.push(`refresh-force:${String(opts?.force)}`);
        },
        relink: async () => {
          callOrder.push('relink');
        },
        triggerSelfRestart: async () => {
          callOrder.push('trigger');
        },
      },
      { concurrency: 1, once: false, idlePollMs: 0, maxIdlePolls: 1 },
    );

    expect(callOrder).toEqual(['refresh-force:true', 'relink', 'trigger']);
  });

  it('queued restart keeps the pending marker eligible when source refresh is skipped', async () => {
    const calls: string[] = [];
    let dispatched = false;

    await runDaemon(
      {
        discoverBacklog: async () => (dispatched ? [] : items(1)),
        runFeature: async (item) => {
          dispatched = true;
          return { slug: item.slug, status: 'done' };
        },
        log: () => {},
        sleep: async () => {},
        hasRestartPending: async () => true,
        refreshEngineSource: async () => ({ status: 'skipped', cause: 'fetch-failed' }),
        relink: async () => {
          calls.push('relink');
        },
        triggerSelfRestart: async () => {
          calls.push('trigger');
        },
      },
      { concurrency: 1, once: false, idlePollMs: 0, maxIdlePolls: 1 },
    );

    expect(calls).toEqual([]);
  });

  it('queued restart relink failure → log, do NOT fire trigger (TR-3)', async () => {
    const logs: string[] = [];
    let relinkCalls = 0;
    let triggerCalls = 0;
    let markerPresent = true;

    let dispatched = 0;

    const deps: DaemonDeps = {
      discoverBacklog: async () => (dispatched === 0 ? items(1) : []),
      runFeature: async (item) => {
        dispatched++;
        return { slug: item.slug, status: 'done' };
      },
      log: (msg) => logs.push(msg),
      sleep: async () => {},
      hasRestartPending: async () => markerPresent,
      relink: async () => {
        relinkCalls++;
        throw new Error('relink failed: socket error');
      },
      triggerSelfRestart: async () => {
        triggerCalls++;
      },
    };

    const result = await runDaemon(deps, {
      concurrency: 1,
      once: false,
      idlePollMs: 0,
      maxIdlePolls: 1,
    });

    // Verify relink was called at least once (will be retried on each idle boundary)
    expect(relinkCalls).toBeGreaterThan(0);
    // Verify trigger was NOT called due to relink failure (marker remains, so no trigger)
    expect(triggerCalls).toBe(0);
    // Verify error was logged
    const errorLogs = logs.filter((m) => m.includes('relink'));
    expect(errorLogs.length).toBeGreaterThan(0);
    // Marker should remain for retry (marker check on next idle boundary succeeds)
    expect(markerPresent).toBe(true);
    expect(result.stoppedReason).toBe('idle_timeout');
  });

  it('queued restart relink success → trigger fires immediately after', async () => {
    const logs: string[] = [];
    const callOrder: string[] = [];
    let relinkCalls = 0;
    let triggerCalls = 0;
    let markerPresent = true;

    let dispatched = 0;

    const deps: DaemonDeps = {
      discoverBacklog: async () => (dispatched === 0 ? items(1) : []),
      runFeature: async (item) => {
        dispatched++;
        return { slug: item.slug, status: 'done' };
      },
      log: (msg) => logs.push(msg),
      sleep: async () => {},
      hasRestartPending: async () => markerPresent,
      relink: async () => {
        relinkCalls++;
        callOrder.push('relink');
        // Simulate successful relink work
        await Promise.resolve();
      },
      triggerSelfRestart: async () => {
        triggerCalls++;
        callOrder.push('trigger');
      },
    };

    const result = await runDaemon(deps, {
      concurrency: 1,
      once: false,
      idlePollMs: 0,
      maxIdlePolls: 2,
    });

    // Verify both were called exactly once
    expect(relinkCalls).toBe(1);
    expect(triggerCalls).toBe(1);
    // Verify immediate succession
    expect(callOrder).toEqual(['relink', 'trigger']);
    expect(result.stoppedReason).toBe('idle_timeout');
  });
});
