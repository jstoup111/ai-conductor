import {
  executeFullSuite,
  type ExecuteFullSuiteOptions,
  type FullSuiteExecutionFailure,
} from './full-suite-executor.js';
import { resolveFullSuiteCommandEntries } from './full-suite-commands.js';
import { buildCommandEnvironment } from './build-command-scope.js';
import type { TestSuiteConfig } from '../types/config.js';

/**
 * BUILD's configured pre-check (adr-2026-08-01-engine-owned-scoped-test-invocation D11).
 *
 * `test_suite.pre_check` is a bounded static check BUILD runs before it hands
 * off. It reuses the aggregate command executor but is never aggregate proof:
 * it writes no evidence and never satisfies the `test_suite` gate.
 */
export const BUILD_PRE_CHECK_FAILED_PREFIX = 'test_suite pre-check failed:';

const OUTPUT_TAIL_LINES = 40;
const OUTPUT_TAIL_BYTES = 256;
const OUTPUT_TAIL_TRUNCATION = '…';

function outputTail(stdout: string, stderr: string): string {
  const lines = `${stdout}\n${stderr}`.split('\n').filter((line) => line.trim() !== '');
  return lines.slice(-OUTPUT_TAIL_LINES).join('\n');
}

function truncateUtf8(value: string, maximumBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maximumBytes) return value;
  const indicatorBytes = Buffer.byteLength(OUTPUT_TAIL_TRUNCATION, 'utf8');
  let result = '';
  let bytes = 0;
  for (const codePoint of Array.from(value).reverse()) {
    const codePointBytes = Buffer.byteLength(codePoint, 'utf8');
    if (bytes + codePointBytes + indicatorBytes > maximumBytes) break;
    result = `${codePoint}${result}`;
    bytes += codePointBytes;
  }
  return `${OUTPUT_TAIL_TRUNCATION}${result}`;
}

interface ReportedPreCheckFailure {
  position: number;
  command: string;
  category: string;
  outputTail: string;
}

function formatReportedPreCheckFailures(failures: readonly ReportedPreCheckFailure[]): string {
  return `${BUILD_PRE_CHECK_FAILED_PREFIX} ${failures.length} failures:\n${failures
    .map(({ position, command, category, outputTail: tail }) => {
      return `${position}. \`${command}\` ${category}; output tail:\n${truncateUtf8(tail, OUTPUT_TAIL_BYTES)}`;
    })
    .join('\n')}`;
}

function unavailablePreCheckFailure(
  entry: NonNullable<TestSuiteConfig['pre_check']>[number],
  position: number,
): ReportedPreCheckFailure {
  return {
    position,
    command: entry.command,
    category: 'unlaunchable',
    outputTail: 'unavailable',
  };
}

function reportedPreCheckFailure(position: number, result: FullSuiteExecutionFailure): ReportedPreCheckFailure {
  return {
    position,
    command: result.command,
    category: result.reason,
    outputTail: outputTail(result.stdout, result.stderr),
  };
}

/**
 * The BUILD completion miss for a failing pre-check, or `null` when no
 * pre-check is configured or every entry exits zero.
 */
export async function runBuildPreCheck(
  projectRoot: string,
  testSuite: TestSuiteConfig | undefined,
  runner?: ExecuteFullSuiteOptions['runner'],
  expectedBase?: string,
): Promise<string | null> {
  const preCheck = testSuite?.pre_check;
  if (preCheck === undefined || preCheck.length === 0) return null;
  if (testSuite?.pre_check_report_all === true) {
    const failures: ReportedPreCheckFailure[] = [];
    for (const [index, entry] of preCheck.entries()) {
      let resolvedEntry;
      try {
        [resolvedEntry] = resolveFullSuiteCommandEntries({
          ...testSuite,
          commands: [entry],
          project_root: projectRoot,
        });
      } catch {
        failures.push(unavailablePreCheckFailure(entry, index + 1));
        continue;
      }
      const result = await executeFullSuite({
        projectRoot,
        testSuite: {
          command: resolvedEntry.command,
          working_directory: resolvedEntry.working_directory,
          timeout_seconds: resolvedEntry.timeout_seconds,
        },
        ...(buildCommandEnvironment(expectedBase) === undefined
          ? {}
          : { environment: buildCommandEnvironment(expectedBase)! }),
        ...(runner === undefined ? {} : { runner }),
      });
      if (!result.ok) failures.push(reportedPreCheckFailure(index + 1, result));
    }
    if (failures.length === 0) return null;
    return formatReportedPreCheckFailures(failures);
  }
  const result = await executeFullSuite({
    projectRoot,
    testSuite: {
      commands: preCheck,
      working_directory: testSuite?.working_directory,
      timeout_seconds: testSuite?.timeout_seconds,
    },
    ...(buildCommandEnvironment(expectedBase) === undefined
      ? {}
      : { environment: buildCommandEnvironment(expectedBase)! }),
    ...(runner === undefined ? {} : { runner }),
  });
  if (result.ok) return null;
  return (
    `${BUILD_PRE_CHECK_FAILED_PREFIX} \`${result.command}\` (${result.cwd}) ${result.reason}; output tail:\n` +
    outputTail(result.stdout, result.stderr)
  );
}
