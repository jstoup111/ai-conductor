import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const target = 'src/conductor/test/acceptance/build-completion-formatting.acceptance.test.ts';
const scratch = mkdtempSync(join(tmpdir(), 'build-formatting-red-'));
const output = join(scratch, 'vitest.json');

try {
  const run = spawnSync('ai-conductor', ['scoped-run', target, '--reporter=json', `--outputFile=${output}`], {
    stdio: 'inherit',
  });
  if (run.error) throw run.error;
  const report = JSON.parse(readFileSync(output, 'utf8'));
  const assertions = report.testResults.flatMap((suite) => suite.assertionResults);
  const failingTests = assertions.filter((test) => test.status === 'failed').map((test) => ({
    name: test.title,
    reason: test.failureMessages[0].split('\n')[0],
  }));
  const evidence = {
    executed: report.numPassedTests + report.numFailedTests,
    passed: report.numPassedTests,
    failed: report.numFailedTests,
    skipped: report.numPendingTests + report.numTodoTests,
    errors: report.testResults.filter((suite) => suite.status === 'failed' && suite.assertionResults.length === 0).length,
    failingTests,
    intentRationale: 'Both BUILD completion routes leave the eligible noncanonical change uncorrected and cannot advance through the final formatting check.',
  };
  process.stdout.write(`ACCEPTANCE_RED_EVIDENCE: ${JSON.stringify(evidence)}\n`);
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
