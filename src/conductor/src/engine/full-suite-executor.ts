import { execa } from 'execa';
import { constants as osConstants } from 'node:os';
import { resolve } from 'node:path';
import { scrubTmuxEnvironment } from '../execution/child-environment.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestSuiteConfig } from '../types/config.js';
import { resolveFullSuiteCommandEntries } from './full-suite-commands.js';

export const DEFAULT_FULL_SUITE_TIMEOUT_MS = 30 * 60 * 1_000;
const FULL_SUITE_TERMINATION_GRACE_MS = 100;

export class FullSuiteRecoveryStartRefusedError extends Error {
  constructor() {
    super('Full-suite recovery execution was no longer admitted before start');
    this.name = 'FullSuiteRecoveryStartRefusedError';
  }
}

/**
 * A verifier may deliberately pass a sparse environment. During Vitest that
 * must not strip the run-scoped temp root from shell fixtures it launches.
 */
function preserveVitestTmpEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const root = process.env.AI_CONDUCTOR_TEST_TMP_ROOT;
  if (root === undefined) return environment;
  const inherited: NodeJS.ProcessEnv = {
    AI_CONDUCTOR_TEST_TMP_ROOT: root,
    TMPDIR: process.env.TMPDIR,
    TMP: process.env.TMP,
    TEMP: process.env.TEMP,
  };
  // A caller can deliberately construct a sparse child environment, but it
  // must not retain a stale real-tmpdir value while the parent test process is
  // scoped to a run root. Ruby/Jekyll honor these variables too, so keeping a
  // caller's `/tmp` here lets their scratch trees bypass the global leak guard.
  return { ...environment, ...inherited };
}

export interface FullSuiteCommandRunnerOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  shell: true;
  timeoutMs: number;
}

export interface FullSuiteCommandSuccess {
  exitCode: 0;
  stdout: string;
  stderr: string;
}

export type FullSuiteCommandRunner = (
  command: string,
  options: FullSuiteCommandRunnerOptions,
) => Promise<FullSuiteCommandSuccess>;

export type FullSuiteWindowsTaskkill = (args: string[]) => Promise<void>;

export interface FullSuiteProcessTreeCleanupDependencies {
  platform?: NodeJS.Platform;
  runWindowsTaskkill?: FullSuiteWindowsTaskkill;
  wait?: (milliseconds: number) => Promise<void>;
  isProcessAlive?: (pid: number) => boolean;
}

export interface FullSuiteExecutionSuccess extends FullSuiteCommandSuccess {
  ok: true;
  command: string;
  cwd: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  plannedEntryCount?: number;
  failedEntryIndex?: never;
  entries?: FullSuiteExecutionAttempt[];
}

interface FullSuiteExecutionFailureBase {
  ok: false;
  command: string;
  cwd: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  stdout: string;
  stderr: string;
  plannedEntryCount?: number;
  failedEntryIndex?: number;
  entries?: FullSuiteExecutionAttempt[];
}

/** A completed list member, including its independently captured diagnostics. */
export interface FullSuiteExecutionAttempt {
  index: number;
  result: 'passed' | 'failed';
  durationMs: number;
  command: string;
  workingDirectory: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  terminationReason: FullSuiteExecutionFailure['reason'] | null;
  stdout: string;
  stderr: string;
}

type FullSuiteExecutionFailureDetails =
  | {
      reason: 'unlaunchable';
      exitCode: 126 | 127 | null;
      signal: null;
    }
  | {
      reason: 'signal';
      exitCode: null;
      signal: NodeJS.Signals;
    }
  | {
      reason: 'timeout';
      exitCode: null;
      signal: null;
    }
  | {
      reason: 'nonzero_exit';
      exitCode: number;
      signal: null;
    }
  | {
      reason: 'internal_error';
      exitCode: null;
      signal: null;
    };

export type FullSuiteExecutionFailure = FullSuiteExecutionFailureBase & FullSuiteExecutionFailureDetails;

export type FullSuiteExecutionResult = FullSuiteExecutionSuccess | FullSuiteExecutionFailure;

export interface ExecuteFullSuiteOptions {
  projectRoot: string;
  testSuite: TestSuiteConfig;
  environment?: NodeJS.ProcessEnv;
  /**
   * Recovery executions reserve their feature-level allowance while the
   * verifier owns the suite lock, but charge it only at the command boundary.
   * A refused start must never reach a suite command.
   */
  beforeExecute?: () => Promise<boolean>;
  runner?: FullSuiteCommandRunner;
  clock?: () => Date;
  /** Test seam for deterministic platform dispatch without a Windows runner. */
  processTreeCleanup?: FullSuiteProcessTreeCleanupDependencies;
}

async function runFullSuiteCommand(
  command: string,
  options: FullSuiteCommandRunnerOptions,
  cleanup: FullSuiteProcessTreeCleanupDependencies = {},
): Promise<FullSuiteCommandSuccess> {
  const platform = cleanup.platform ?? process.platform;
  const subprocess = execa(command, {
    cwd: options.cwd,
    env: options.env,
    extendEnv: false,
    shell: options.shell,
    detached: platform !== 'win32',
  });
  let timedOut = false;
  let cleanupPromise: Promise<void> | undefined;
  const timeout = setTimeout(() => {
    timedOut = true;
    cleanupPromise = terminateProcessTree(subprocess.pid, (signal) => subprocess.kill(signal), cleanup);
    void cleanupPromise.catch(() => undefined);
  }, options.timeoutMs);
  try {
    const result = await subprocess;
    if (timedOut) {
      await cleanupPromise;
      throw Object.assign(new Error('Full-suite command exceeded its timeout'), {
        timedOut: true,
        stdout: result.stdout,
        stderr: result.stderr,
      });
    }
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    await cleanupPromise;
    if (timedOut && typeof error === 'object' && error !== null) {
      Object.assign(error, { timedOut: true });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

const UNLAUNCHABLE_CODES = new Set(['EACCES', 'ENOENT', 'ENOEXEC', 'ENOTDIR', 'EPERM']);
const SIGNAL_BY_SHELL_EXIT_CODE = new Map<number, NodeJS.Signals>(
  Object.entries(osConstants.signals).map(([signal, number]) => [128 + number, signal as NodeJS.Signals]),
);

function signalPosixProcessTree(
  pid: number | undefined,
  killDirectProcess: (signal: NodeJS.Signals) => boolean,
  signal: NodeJS.Signals,
): void {
  try {
    if (pid !== undefined) {
      process.kill(-pid, signal);
    } else {
      killDirectProcess(signal);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

async function runWindowsTaskkill(args: string[]): Promise<void> {
  await execa('taskkill', args);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;
    throw error;
  }
}

function cleanupFailureMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : 'unknown taskkill failure';
}

function killDirectProcessSafely(killDirectProcess: (signal: NodeJS.Signals) => boolean): void {
  try {
    killDirectProcess('SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

async function terminateWindowsProcessTree(
  pid: number | undefined,
  killDirectProcess: (signal: NodeJS.Signals) => boolean,
  dependencies: FullSuiteProcessTreeCleanupDependencies,
): Promise<void> {
  if (pid === undefined) {
    killDirectProcessSafely(killDirectProcess);
    throw new Error('Windows process-tree cleanup failed: process ID unavailable');
  }
  const taskkill = dependencies.runWindowsTaskkill ?? runWindowsTaskkill;
  const wait = dependencies.wait ?? delay;
  const processAlive = dependencies.isProcessAlive ?? isProcessAlive;
  let forceRequired = false;
  try {
    await taskkill(['/PID', String(pid), '/T']);
  } catch {
    forceRequired = true;
  }
  if (!forceRequired) {
    await wait(FULL_SUITE_TERMINATION_GRACE_MS);
    forceRequired = processAlive(pid);
  }
  if (!forceRequired) return;
  try {
    await taskkill(['/PID', String(pid), '/T', '/F']);
  } catch (error) {
    killDirectProcessSafely(killDirectProcess);
    throw new Error(`Windows process-tree cleanup failed: ${cleanupFailureMessage(error)}`);
  }
}

async function terminateProcessTree(
  pid: number | undefined,
  killDirectProcess: (signal: NodeJS.Signals) => boolean,
  dependencies: FullSuiteProcessTreeCleanupDependencies,
): Promise<void> {
  if ((dependencies.platform ?? process.platform) === 'win32') {
    return terminateWindowsProcessTree(pid, killDirectProcess, dependencies);
  }
  signalPosixProcessTree(pid, killDirectProcess, 'SIGTERM');
  await (dependencies.wait ?? delay)(FULL_SUITE_TERMINATION_GRACE_MS);
  signalPosixProcessTree(pid, killDirectProcess, 'SIGKILL');
}

function errorRecord(error: unknown): Record<string, unknown> {
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
}

function errorOutput(error: Record<string, unknown>, stream: 'stdout' | 'stderr', includeErrorMessage = false): string {
  const output = error[stream];
  if (typeof output === 'string' && output.length > 0) return output;
  if (stream !== 'stderr') return '';
  if (typeof error.shortMessage === 'string') return error.shortMessage;
  return includeErrorMessage && typeof error.message === 'string' ? error.message : '';
}

function classifyFailure(error: Record<string, unknown>): FullSuiteExecutionFailureDetails {
  if (error.timedOut === true) {
    return { reason: 'timeout', exitCode: null, signal: null };
  }
  const signal = typeof error.signal === 'string' ? (error.signal as NodeJS.Signals) : null;
  if (signal !== null) return { reason: 'signal', exitCode: null, signal };

  const exitCode = Number.isInteger(error.exitCode) ? (error.exitCode as number) : null;
  if (typeof error.code === 'string' && UNLAUNCHABLE_CODES.has(error.code)) {
    return {
      reason: 'unlaunchable',
      exitCode: exitCode === 126 || exitCode === 127 ? exitCode : null,
      signal: null,
    };
  }
  if (exitCode === 126 || exitCode === 127) {
    return { reason: 'unlaunchable', exitCode, signal: null };
  }
  const shellSignal = exitCode === null ? undefined : SIGNAL_BY_SHELL_EXIT_CODE.get(exitCode);
  if (shellSignal !== undefined) {
    return { reason: 'signal', exitCode: null, signal: shellSignal };
  }
  if (exitCode !== null && exitCode !== 0) {
    return { reason: 'nonzero_exit', exitCode, signal: null };
  }
  return { reason: 'internal_error', exitCode: null, signal: null };
}

export async function executeFullSuite(options: ExecuteFullSuiteOptions): Promise<FullSuiteExecutionResult> {
  const {
    projectRoot,
    testSuite,
    environment = process.env,
    beforeExecute,
    runner: configuredRunner,
    clock = () => new Date(),
    processTreeCleanup,
  } = options;
  const runner =
    configuredRunner ?? ((command, runnerOptions) => runFullSuiteCommand(command, runnerOptions, processTreeCleanup));
  if (testSuite.command === undefined && testSuite.commands === undefined) {
    throw new Error('test_suite.command or test_suite.commands is required for aggregate execution');
  }
  const entries =
    testSuite.commands === undefined
      ? [
          {
            command: testSuite.command!,
            working_directory: resolve(projectRoot, testSuite.working_directory ?? '.'),
            timeout_seconds: testSuite.timeout_seconds ?? DEFAULT_FULL_SUITE_TIMEOUT_MS / 1_000,
          },
        ]
      : resolveFullSuiteCommandEntries({ ...testSuite, project_root: projectRoot });
  const listExecution = testSuite.commands !== undefined;
  const attempts: FullSuiteExecutionAttempt[] = [];
  const aggregateStarted = clock();
  if (beforeExecute !== undefined && !(await beforeExecute())) {
    throw new FullSuiteRecoveryStartRefusedError();
  }
  for (const [index, entry] of entries.entries()) {
    const command = entry.command;
    const cwd = entry.working_directory;
    const timeoutMs = entry.timeout_seconds * 1_000;
    // Scalar execution retains its historical two clock reads. List members
    // begin at the aggregate start for index zero and at the preceding settle.
    const started = index === 0 ? aggregateStarted : clock();
    try {
      const result = await runner(command, {
        cwd,
        env: preserveVitestTmpEnvironment(scrubTmuxEnvironment(environment)),
        shell: true,
        timeoutMs,
      });
      const ended = clock();
      attempts.push({
        index,
        result: 'passed',
        durationMs: ended.getTime() - started.getTime(),
        command,
        workingDirectory: cwd,
        exitCode: 0,
        signal: null,
        terminationReason: null,
        stdout: result.stdout,
        stderr: result.stderr,
      });
      if (index !== entries.length - 1) continue;
      return {
        ok: true,
        command,
        cwd,
        startedAt: aggregateStarted.toISOString(),
        endedAt: ended.toISOString(),
        durationMs: ended.getTime() - aggregateStarted.getTime(),
        ...result,
        ...(listExecution ? { plannedEntryCount: entries.length, entries: attempts } : {}),
      };
    } catch (error) {
      const failure = errorRecord(error);
      const classification = classifyFailure(failure);
      const ended = clock();
      attempts.push({
        index,
        result: 'failed',
        durationMs: ended.getTime() - started.getTime(),
        command,
        workingDirectory: cwd,
        exitCode: classification.exitCode,
        signal: classification.signal,
        terminationReason: classification.reason,
        stdout: errorOutput(failure, 'stdout'),
        stderr: errorOutput(failure, 'stderr', classification.reason === 'internal_error'),
      });
      return {
        ok: false,
        ...classification,
        command,
        cwd,
        startedAt: aggregateStarted.toISOString(),
        endedAt: ended.toISOString(),
        durationMs: ended.getTime() - aggregateStarted.getTime(),
        stdout: errorOutput(failure, 'stdout'),
        stderr: errorOutput(failure, 'stderr', classification.reason === 'internal_error'),
        ...(listExecution ? { plannedEntryCount: entries.length, failedEntryIndex: index, entries: attempts } : {}),
      };
    }
  }
  throw new Error('test_suite.commands must not be empty');
}
