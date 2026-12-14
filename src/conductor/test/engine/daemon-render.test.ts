// Covers: task:2, task:3, task:4, task:6, task:7, task:23
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import chalk from 'chalk';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// daemon-cli transitively imports the provider layer (execa); stub it so this
// pure-formatting test doesn't pull a live process dependency.
vi.mock('execa', () => ({ execa: vi.fn() }));

import { renderDaemonEvent, resetRenderedReclaimRetentions } from '../../src/daemon-cli.js';
import { renderedEventTypes } from '../../src/engine/event-sinks.js';
import type { ConductorEvent } from '../../src/types/index.js';

// eslint-disable-next-line no-control-regex
const ANSI = /\[[0-9;]*m/;

function lines(event: ConductorEvent): string[] {
  const out: string[] = [];
  renderDaemonEvent(event, (m) => out.push(m));
  return out;
}

const originalLevel = chalk.level;
afterEach(() => {
  chalk.level = originalLevel;
  resetRenderedReclaimRetentions();
});

describe('renderDaemonEvent', () => {
  // Force color off so the formatting assertions below are byte-exact and
  // independent of the runner's TTY / FORCE_COLOR state.
  beforeEach(() => {
    chalk.level = 0;
  });

  it('renders step boundaries', () => {
    expect(lines({ type: 'step_started', step: 'build', index: 5 })).toEqual(['· ▶ build']);
    expect(lines({ type: 'step_completed', step: 'build', status: 'done' })).toEqual(['·   build ✓ done']);
  });

  it('renders executor protocol mismatches with the restart disposition', () => {
    expect(
      lines({
        type: 'executor_protocol_mismatch',
        slug: 'feature-a',
        engineVersionId: '20261019T120000Z-abcdef123456',
        expectedProtocolVersion: 2,
        actualProtocolVersion: 1,
        reason: 'executor protocol mismatch: expected 2, received 1',
        restartRequested: true,
      }),
    ).toEqual([
      '· executor feature-a protocol mismatch: executor protocol mismatch: expected 2, received 1 (restart requested)',
    ]);
  });

  // Covers: S2.1
  it('renders an attributed process death with its cause and observed memory', () => {
    expect(
      lines({
        type: 'process_death_attributed',
        process: 'executor-child',
        pid: 123,
        slug: 'feature-a',
        signal: 'SIGKILL',
        cause: 'oom-kill',
        killer: 'kernel',
        lastRss: 512 * 1024 * 1024,
        lastRssAt: '2026-12-13T00:00:00.000Z',
        oomRss: 600 * 1024 * 1024,
      }),
    ).toEqual([
      '· executor-child feature-a (pid 123) died: oom-kill by kernel; last rss 512 MB at 2026-12-13T00:00:00.000Z; reported rss 600 MB',
    ]);
  });

  it('renders build tree witnesses without changing legacy or non-build lines', () => {
    expect(
      lines({ type: 'step_completed', step: 'build', status: 'done', treeBefore: 'abc123456', treeAfter: 'abc123456' }),
    ).toEqual(['·   build ✓ done (tree abc1234 unchanged)']);
    expect(
      lines({ type: 'step_completed', step: 'build', status: 'done', treeBefore: 'abc123456', treeAfter: 'def567890' }),
    ).toEqual(['·   build ✓ done (tree abc1234..def5678)']);
    expect(
      lines({ type: 'step_completed', step: 'build', status: 'done', treeBefore: null, treeAfter: 'def567890' }),
    ).toEqual(['·   build ✓ done (tree unknown)']);
    expect(
      lines({ type: 'step_completed', step: 'plan', status: 'done', treeBefore: 'abc', treeAfter: 'def' }),
    ).toEqual(['·   plan ✓ done']);
    expect(lines({ type: 'step_completed', step: 'build', status: 'done', treeBefore: 'abc123456' })).toEqual([
      '·   build ✓ done',
    ]);
  });

  it('bounds a failed test_suite to its summary line and points at the full output (#3337)', () => {
    const error = [
      'Excerpt only. The complete suite output (122348 bytes, every failure) is in .pipeline/test-suite-output.log; read it and fix every failure it lists before rerunning.',
      'Suite #2/3 (index 1) failed: command npm test; directory /repo; duration 10ms; exit code 1; 1 unexecuted.',
      'warning: core.fsyncObjectFiles is deprecated; use core.fsync instead',
      "error: unknown option '--step'",
    ].join('\n');
    expect(lines({ type: 'step_failed', step: 'test_suite', error, retryCount: 1 })).toEqual([
      '· ✗ test_suite failed (try 1): Excerpt only. The complete suite output (122348 bytes, every failure) is in .pipeline/test-suite-output.log; read it and fix every failure it lists before rerunning. (+3 more lines omitted; full output in test-suite-output.log)',
    ]);
    expect(lines({ type: 'step_failed', step: 'test_suite', error: 'Full test suite failed', retryCount: 1 })).toEqual([
      '· ✗ test_suite failed (try 1): Full test suite failed',
    ]);
  });

  it('renders failures', () => {
    expect(lines({ type: 'step_failed', step: 'build', error: 'boom', retryCount: 2 })).toEqual([
      '· ✗ build failed (try 2): boom',
    ]);
    expect(lines({ type: 'step_failed', step: 'build', error: 'boom\nat frame', retryCount: 2 })).toEqual([
      '· ✗ build failed (try 2): boom',
      '· │ at frame',
    ]);
    expect(
      lines({
        type: 'step_refused',
        step: 'build',
        kind: 'needs-human',
        reason: 'operator judgement required',
      }),
    ).toEqual(['· ✋ build refused (needs-human): operator judgement required']);
    expect(
      lines({
        type: 'step_status_write_refused',
        field: 'manual_test',
        expected: 'skipped',
        requested: 'stale',
        intent: 'restage ship tail after build kickback',
      }),
    ).toEqual(['· ✋ manual_test status write refused: skipped → stale (restage ship tail after build kickback)']);
    expect(lines({ type: 'step_inapplicable', step: 'manual_test', reason: 'no UI', decider: 'unknown' })).toEqual([
      '· ⊘ manual_test inapplicable: no UI',
    ]);
    expect(lines({ type: 'step_inapplicable_ignored', cause: 'branch-only', step: 'manual_test' })).toEqual([
      '· ⊘ step applicability ignored (branch-only: manual_test)',
    ]);
    expect(
      lines({ type: 'step_inapplicable_refused', step: 'manual_test', reason: 'late', priorStatus: 'done' }),
    ).toEqual(['· ✋ manual_test applicability refused (done): late']);
  });

  it('renders an ownership refusal with the same reason and remedy as the terminal', () => {
    expect(
      lines({
        type: 'github_operation_refused',
        operator: 'alice',
        target: { repository: 'acme/owned', kind: 'issue', number: 17 },
        operation: 'issue.comment.create',
        reason: 'other-owner',
        remedy: 'ask-resource-owner',
      }),
    ).toEqual([
      '· ✋ GitHub operation refused: issue.comment.create on acme/owned#17 (other-owner); remedy: ask-resource-owner',
    ]);
  });

  it('renders unavailable tracker-backend exclusions', () => {
    expect(
      lines({
        type: 'tracker_backend_unavailable',
        project: 'acme/jira-project',
        backend: 'jira',
        reason: 'no-adapter',
      }),
    ).toEqual(['· ⚠ tracker backend unavailable: acme/jira-project selected jira (no-adapter)']);
  });

  it('renders an unavailable read-only review capability with its provider, platform, and reason', () => {
    expect(
      lines({
        type: 'build_review_read_only_capability',
        provider: 'codex',
        platform: 'linux',
        status: 'unavailable',
        reason: 'probe write was not refused',
      }),
    ).toEqual(['· ⚠ build_review read-only capability unavailable: codex on linux — probe write was not refused']);
  });

  it('renders every confidence-suppressed build-review finding alongside the outer verdict', () => {
    expect(
      lines({
        type: 'build_review_outer_verdict',
        lapId: 'lap-current',
        rawVerdict: 'FAIL',
        effectiveVerdict: 'PASS',
        suppressedFindings: [
          { rubric: 'testQuality', findingId: 'sha256:one', confidence: 69, floor: 70 },
          { rubric: 'testQuality', findingId: 'sha256:two', confidence: 40, floor: 50 },
        ],
      }),
    ).toEqual([
      '·   build_review suppressed testQuality:sha256:one (confidence 69 < floor 70)',
      '·   build_review suppressed testQuality:sha256:two (confidence 40 < floor 50)',
      '·   build_review [lap-current] outer verdict: PASS (raw: FAIL)',
    ]);
  });

  it('emits the outer verdict without suppression lines when suppressed findings are absent or empty', () => {
    expect(
      lines({ type: 'build_review_outer_verdict', lapId: 'lap-current', rawVerdict: 'FAIL', effectiveVerdict: 'PASS' }),
    ).toEqual(['·   build_review [lap-current] outer verdict: PASS (raw: FAIL)']);
    expect(
      lines({
        type: 'build_review_outer_verdict',
        lapId: 'lap-current',
        rawVerdict: 'FAIL',
        effectiveVerdict: 'PASS',
        suppressedFindings: [],
      }),
    ).toEqual(['·   build_review [lap-current] outer verdict: PASS (raw: FAIL)']);
  });

  it('renders tail diagnostics without source record contents', () => {
    expect(
      lines({
        type: 'pipeline_tail_diagnostic',
        reason: 'malformed-line',
        path: '.pipeline/pipeline-events.jsonl',
        byteOffset: 42,
      }),
    ).toEqual(['· ⚠ pipeline tail malformed-line: .pipeline/pipeline-events.jsonl at byte 42']);
  });

  it('renders exact operator park boundaries without lifecycle semantics', () => {
    expect([
      lines({
        type: 'operator_park_boundary',
        featureSlug: 'serial-feature',
        boundary: { kind: 'step', name: 'memory' },
      }),
      lines({
        type: 'operator_park_boundary',
        featureSlug: 'group-feature',
        boundary: { kind: 'group', name: 'ship-validation' },
      }),
      lines({
        type: 'operator_park_boundary',
        featureSlug: 'early-feature',
        boundary: { kind: 'pre-first-unit' },
      }),
    ]).toEqual([
      ['· ⏸ operator park[serial-feature]: settled after step memory'],
      ['· ⏸ operator park[group-feature]: settled after group ship-validation'],
      ['· ⏸ operator park[early-feature]: before first scheduling unit'],
    ]);
  });

  it('renders declined attempt and member attempt operator park boundaries', () => {
    expect([
      lines({
        type: 'operator_park_boundary',
        featureSlug: 'serial-feature',
        boundary: { kind: 'attempt', step: 'build', attempt: 2 },
      }),
      lines({
        type: 'operator_park_boundary',
        featureSlug: 'group-feature',
        boundary: { kind: 'attempt', step: 'build', attempt: 1, member: 'manual_test' },
      }),
    ]).toEqual([
      ['· ⏸ operator park[serial-feature]: declined attempt 2 for step build'],
      ['· ⏸ operator park[group-feature]: declined attempt 1 for group step build member manual_test'],
    ]);
  });

  it('renders step_retry with reason and progress delta', () => {
    const output = lines({
      type: 'step_retry',
      step: 'build',
      attempt: 2,
      maxAttempts: 3,
      reason: '5/11 tasks pending/not completed: 3, 6',
      resolvedBefore: 3,
      resolvedAfter: 5,
    });
    expect(output).toHaveLength(1);
    const line = output[0];
    expect(line).toContain('build');
    expect(line).toContain('2/3');
    expect(line).toContain('5/11 tasks pending/not completed: 3, 6');
    expect(line).toContain('3→5 tasks');
  });

  it('renders step_retry with its progress allowance', () => {
    const output = lines({
      type: 'step_retry',
      step: 'build',
      attempt: 2,
      maxAttempts: 3,
      reason: 'tasks remain',
      progressAttempt: 2,
      progressAttemptCeiling: 30,
    });

    expect(output[0]).toContain('2/3 (progress allowance: attempt 2 of 30)');
  });

  it('renders step_retry without progress delta and collapses multi-line reason', () => {
    const output = lines({
      type: 'step_retry',
      step: 'test_suite',
      attempt: 1,
      maxAttempts: 2,
      reason: 'timeout\nexpected: 5s\nactual: 10s',
    });
    expect(output).toHaveLength(1);
    const line = output[0];
    expect(line).not.toContain('\n');
    expect(line).toContain('test');
    expect(line).toContain('1/2');
    expect(line).not.toMatch(/\d→\d\s+tasks/);
  });

  it('renders kickback with the ×N counter', () => {
    expect(lines({ type: 'kickback', from: 'build', to: 'plan', evidence: 'AC missing', count: 1 })).toEqual([
      '↩ KICKBACK: build re-opened plan — AC missing (×1)',
    ]);
  });

  it('renders kickback with a ×N counter greater than one', () => {
    expect(lines({ type: 'kickback', from: 'build', to: 'plan', evidence: 'AC missing', count: 2 })).toEqual([
      '↩ KICKBACK: build re-opened plan — AC missing (×2)',
    ]);
  });

  it('renders kickback without a dangling separator when evidence is missing', () => {
    expect(lines({ type: 'kickback', from: 'build', to: 'plan', evidence: undefined, count: 1 })).toEqual([
      '↩ KICKBACK: build re-opened plan (×1)',
    ]);
  });

  it('renders navigation_back as an operator BACK line', () => {
    expect(lines({ type: 'navigation_back', from: 'manual_test', to: 'build' })).toEqual([
      '↰ BACK: manual_test → build (operator)',
    ]);
  });

  it('renders an operator rewind with its target and demoted steps', () => {
    expect(
      lines({
        type: 'operator_rewind',
        operator: 'james',
        target: 'build',
        demoted: ['build', 'test_suite', 'build_review'],
      }),
    ).toEqual(['↶ REWIND: build (operator; demoted build, test_suite, build_review)']);
  });

  it.each([
    [{ type: 'project_setup', ran: true, reason: 'no-marker' } as const, '· project setup ran (no-marker)'],
    [{ type: 'project_setup', ran: false, reason: 'marker-valid' } as const, '· project setup skipped (marker-valid)'],
    [{ type: 'project_setup', ran: false, reason: 'no-script' } as const, '· project setup skipped (no-script)'],
  ])('renders project setup state and reason for %#', (event, expected) => {
    expect(lines(event)).toEqual([expected]);
  });

  it.each(['engine-committed', 'accepted-existing-commit', 'verified-no-tree-change'] as const)(
    'renders setup repair success disposition %s',
    (disposition) => {
      expect(lines({ type: 'setup_repair', disposition, preservedPaths: [] })).toEqual([
        `· setup repair ${disposition}`,
      ]);
    },
  );

  it('renders setup repair rejections with only the evidence that exists', () => {
    expect(
      lines({
        type: 'setup_repair',
        disposition: 'rejected',
        reason: 'setup-drift',
        quarantineRef: 'wip/setup-quarantine-render',
        preservedPaths: ['src/repair.ts'],
      }),
    ).toEqual(['· setup repair rejected (setup-drift; wip/setup-quarantine-render)']);
    expect(
      lines({
        type: 'setup_repair',
        disposition: 'rejected',
        reason: 'preservation-failed',
        preservedPaths: [],
      }),
    ).toEqual(['· setup repair rejected (preservation-failed)']);
  });

  it('renders plan-growth counts with each gate and the current cap', () => {
    expect(
      lines({
        type: 'plan_growth',
        authored: 19,
        added: 3,
        byGate: { prd_audit: 3 },
        remaining: 1,
      }),
    ).toEqual(['· PLAN GROWTH: authored 19; added 3 (prd_audit: 3); remaining 1/4']);
  });

  it('renders halt and convergence', () => {
    expect(lines({ type: 'loop_halt', reason: 'cap' })).toEqual(['· ✋ loop halted: cap']);
    expect(
      lines({
        type: 'halt_marker_write_failed',
        path: '.pipeline/HALT',
        reason: 'permission denied',
      }),
    ).toEqual(['· ✋ halt marker write failed: .pipeline/HALT — permission denied']);
    expect(lines({ type: 'loop_converged' })).toEqual(['· ✓ gate loop converged']);
  });

  it('renders a rebase conflict halt with the bounded conflict summary', () => {
    expect(
      lines({
        type: 'rebase_conflict_halt',
        reason: 'conflict requires human resolution',
        conflicts: ['src/a.ts', 'src/b.ts'],
      }),
    ).toEqual(['· ✋ rebase conflict halted: conflict requires human resolution (src/a.ts, src/b.ts)']);
  });

  it('renders closed FINISH publication progress and dispositions without raw evidence', () => {
    expect(
      lines({
        type: 'finish_publication_transition',
        phase: 'started',
        transition: 'write_shipped_record',
      } as ConductorEvent),
    ).toEqual(['·   ▶ FINISH publication: write_shipped_record']);
    expect(
      lines({
        type: 'finish_publication_blocked',
        condition: 'release_readiness_missing',
      } as ConductorEvent),
    ).toEqual(['· ✋ FINISH publication blocked: release_readiness_missing']);
    expect(
      lines({
        type: 'finish_publication_disposition',
        disposition: 'retry_build',
      } as ConductorEvent),
    ).toEqual(['· ↩ FINISH publication: route to BUILD']);
  });

  it('renders structured release-readiness blockers with their code and unsatisfied steps', () => {
    expect(
      lines({
        type: 'finish_publication_blocked',
        condition: {
          code: 'release_readiness_missing',
          steps: ['compliance-gate', 'notes-gate'],
        },
      }),
    ).toEqual(['· ✋ FINISH publication blocked: release_readiness_missing (steps: compliance-gate, notes-gate)']);
  });

  it('renders a mergeable skip distinctly from an already-current branch', () => {
    expect(lines({ type: 'rebase_noop' })).toEqual([]);
    // The skip line names the ref, its sha and its kind: a line that says only
    // "with base" cannot be audited after the fact.
    expect(
      lines({
        type: 'rebase_mergeable_skip',
        baseRef: 'origin/main',
        baseSha: 'c6839018bf47c0de1234',
        baseKind: 'remote',
      } as unknown as ConductorEvent),
    ).toEqual([
      '· ✓ rebase skipped — cleanly mergeable with origin/main@c6839018bf47 (remote), ' +
        'no code/test changes on it since the merge-base',
    ]);
    // Legacy/absent fields still render, without inventing a ref.
    expect(lines({ type: 'rebase_mergeable_skip' } as unknown as ConductorEvent)).toEqual([
      '· ✓ rebase skipped — cleanly mergeable with base, no code/test changes on it since the merge-base',
    ]);
  });

  it('renders ci_failed event with ✋ halt-monitor marker', () => {
    expect(
      lines({
        type: 'ci_failed',
        prUrl: 'https://github.com/org/repo/pull/123',
        slug: 'org/repo',
        checks: ['test', 'lint'],
        attempts: 1,
        phase: 'detected',
      }),
    ).toEqual(['· ✋ ci_failed[org/repo]: phase=detected attempts=1 checks=[test,lint]']);
  });

  it('renders ci_failed exhausted phase', () => {
    expect(
      lines({
        type: 'ci_failed',
        prUrl: 'https://github.com/org/repo/pull/456',
        slug: 'myorg/myrepo',
        checks: ['build'],
        attempts: 2,
        phase: 'exhausted',
      }),
    ).toEqual(['· ✋ ci_failed[myorg/myrepo]: phase=exhausted attempts=2 checks=[build]']);
  });

  it('renders reclaimed and failed worktree reclamation outcomes but not retained outcomes', () => {
    expect(
      lines({
        type: 'worktree_reclaim_reclaimed',
        slug: 'merged-feature',
        branch: 'feat/daemon-merged-feature',
        proof: 'ancestry',
      }),
    ).toHaveLength(1);
    expect(
      lines({
        type: 'worktree_reclaim_reclaimed',
        slug: 'branchless-parked-feature',
      }),
    ).toHaveLength(1);
    expect(
      lines({
        type: 'worktree_reclaim_failed',
        slug: 'merged-feature',
        branch: 'feat/daemon-merged-feature',
        refusal: 'branch-delete-failed',
      }),
    ).toEqual(['· ✗ worktree reclaim failed merged-feature (feat/daemon-merged-feature; branch-delete-failed)']);
    expect(
      lines({
        type: 'worktree_reclaim_retained',
        slug: 'active-feature',
        reason: 'in-flight',
      }),
    ).toEqual([]);
  });

  it.each([
    'no-merge-proof',
    'unmerged-commits',
    'branch-behind-merged-head',
    'dirty-worktree',
    'in-flight',
    'record-missing',
    'ancestry-check-failed',
  ])('renders a %s refusal as a retained worktree, not a failed reclaim', (refusal) => {
    expect(
      lines({
        type: 'worktree_reclaim_failed',
        slug: 'kept-feature',
        branch: 'hotfix/kept-feature',
        refusal,
      }),
    ).toEqual([`· ↷ worktree retained kept-feature (hotfix/kept-feature; ${refusal})`]);
  });

  it.each(['worktree-remove-failed', 'branch-delete-failed', 'unpark-failed'])(
    'renders a %s refusal as a failed reclaim on every sweep',
    (refusal) => {
      const event: ConductorEvent = { type: 'worktree_reclaim_failed', slug: 'broken', branch: 'fix/broken', refusal };
      expect([...lines(event), ...lines(event)]).toEqual([
        `· ✗ worktree reclaim failed broken (fix/broken; ${refusal})`,
        `· ✗ worktree reclaim failed broken (fix/broken; ${refusal})`,
      ]);
    },
  );

  it('renders a retained worktree once per slug until its reason changes or it is reclaimed', () => {
    const retained = (slug: string, refusal: string): ConductorEvent => ({
      type: 'worktree_reclaim_failed',
      slug,
      branch: `fix/${slug}`,
      refusal,
    });

    const rendered = [
      // Sweep 1
      ...lines(retained('open-pr', 'no-merge-proof')),
      ...lines(retained('dirty', 'dirty-worktree')),
      // Sweep 2: identical dispositions
      ...lines(retained('open-pr', 'no-merge-proof')),
      ...lines(retained('dirty', 'dirty-worktree')),
      // Sweep 3: one reason changes
      ...lines(retained('open-pr', 'no-merge-proof')),
      ...lines(retained('dirty', 'unmerged-commits')),
      // A reclaim clears memory; a recreated worktree of that slug renders again.
      ...lines({ type: 'worktree_reclaim_reclaimed', slug: 'open-pr', branch: 'fix/open-pr', proof: 'merged-pr-head' }),
      ...lines(retained('open-pr', 'no-merge-proof')),
    ];

    expect(rendered).toEqual([
      '· ↷ worktree retained open-pr (fix/open-pr; no-merge-proof)',
      '· ↷ worktree retained dirty (fix/dirty; dirty-worktree)',
      '· ↷ worktree retained dirty (fix/dirty; unmerged-commits)',
      '· ✓ worktree reclaimed open-pr (fix/open-pr; merged-pr-head)',
      '· ↷ worktree retained open-pr (fix/open-pr; no-merge-proof)',
    ]);
  });

  it('renders sealed-artifact remediation redirects with their gap and artifact', () => {
    expect(
      lines({
        type: 'remediation_sealed_artifact_redirect',
        gapId: 'sealed-gap',
        artifact: '.docs/specs/another-feature.md',
      }),
    ).toEqual(['· ↩ remediation gap sealed-gap → plan — sealed artifact .docs/specs/another-feature.md']);
  });

  it('renders a sealed-artifact redirect with its quoted directing clause and source', () => {
    expect(
      lines({
        type: 'remediation_sealed_artifact_redirect',
        gapId: 'sealed-gap',
        artifact: '.docs/specs/another-feature.md',
        directingClause: 'Amend .docs/specs/another-feature.md with the corrected assertion.',
        directingSource: 'task title',
      } as unknown as ConductorEvent),
    ).toEqual([
      '· ↩ remediation gap sealed-gap → plan — sealed artifact .docs/specs/another-feature.md ' +
        '— task title: "Amend .docs/specs/another-feature.md with the corrected assertion."',
    ]);
  });

  it('renders rejected remediation dispositions with the accepted vocabulary', () => {
    expect(
      lines({
        type: 'remediation_disposition_rejected',
        gapId: 'gap-1',
        disposition: 'unknown-disposition',
        accepted: ['build', 'plan'],
      }),
    ).toEqual(['· ✗ remediation gap gap-1 dropped — disposition "unknown-disposition" not in [build, plan]']);
    expect(
      lines({
        type: 'remediation_disposition_rejected',
        gapId: 'gap-2',
        disposition: 'unknown-category',
        accepted: ['build', 'plan'],
        field: 'category',
      }),
    ).toEqual(['· ✗ remediation gap gap-2 dropped — category "unknown-category" not in [build, plan]']);
  });

  it('renders each protected-artifact reseal event as one human-readable line', () => {
    expect([
      lines({
        type: 'protected_artifact_reseal',
        paths: [
          {
            path: '.docs/plans/feature.md',
            priorFingerprint: 'old-fingerprint',
            newFingerprint: 'new-fingerprint',
          },
        ],
        reason: 'correct an accepted plan',
        fromCommit: 'abc123',
        toCommit: 'def456',
      }),
      lines({
        type: 'protected_artifact_reseal_refused',
        reason: 'operator rationale',
        condition: 'unlisted-drift',
        path: '.docs/stories/feature.md',
      }),
    ]).toEqual([
      [expect.stringMatching(/reseal.*\.docs\/plans\/feature\.md/i)],
      [expect.stringMatching(/reseal.*\.docs\/stories\/feature\.md/i)],
    ]);
  });

  it('renders a satisfied verdict separately from its provider-completion line', () => {
    expect([
      lines({ type: 'provider_attempt', step: 'plan', provider: 'codex', outcome: 'success', invoked: true }),
      lines({ type: 'gate_verdict', step: 'plan', satisfied: true, reason: 'covered' }),
    ]).toEqual([['·   plan via codex ✓'], ['· gate plan: satisfied — covered']]);
  });

  it('renders a reasonless satisfied verdict without a trailing separator', () => {
    expect(lines({ type: 'gate_verdict', step: 'plan', satisfied: true })).toEqual(['· gate plan: satisfied']);
  });

  it('keeps the unsatisfied gate verdict line byte-identical', () => {
    expect(lines({ type: 'gate_verdict', step: 'plan', satisfied: false, reason: 'uncovered' })).toEqual([
      '· gate plan: unsatisfied — uncovered',
    ]);
  });
});

describe('renderDaemonEvent coloring', () => {
  it('emits ANSI color when the terminal supports it', () => {
    chalk.level = 1;
    const [line] = lines({ type: 'step_completed', step: 'build', status: 'done' });
    expect(line).toMatch(ANSI);
    // Text content is preserved underneath the color codes.
    // eslint-disable-next-line no-control-regex
    expect(line.replace(/\[[0-9;]*m/g, '')).toBe('·   build ✓ done');
  });

  it('stays plain text when color is disabled (NO_COLOR / non-TTY)', () => {
    chalk.level = 0;
    const [line] = lines({ type: 'step_failed', step: 'build', error: 'boom', retryCount: 2 });
    expect(line).not.toMatch(ANSI);
    expect(line).toBe('· ✗ build failed (try 2): boom');
  });

  it('emits ANSI color for kickback lines with text preserved underneath', () => {
    chalk.level = 1;
    const [line] = lines({
      type: 'kickback',
      from: 'build',
      to: 'plan',
      evidence: 'AC missing',
      count: 1,
    });
    expect(line).toMatch(ANSI);
    // eslint-disable-next-line no-control-regex
    expect(line.replace(/\[[0-9;]*m/g, '')).toBe('↩ KICKBACK: build re-opened plan — AC missing (×1)');
  });

  it('emits ANSI color for navigation_back lines with text preserved underneath', () => {
    chalk.level = 1;
    const [line] = lines({ type: 'navigation_back', from: 'manual_test', to: 'build' });
    expect(line).toMatch(ANSI);
    // eslint-disable-next-line no-control-regex
    expect(line.replace(/\x1b\[[0-9;]*m/g, '')).toBe('↰ BACK: manual_test → build (operator)');
  });
});

describe('renderDaemonEvent distinctness and completeness guards', () => {
  beforeEach(() => {
    chalk.level = 0;
  });

  it('renders an executor start with its pinned and supervisor engine versions', () => {
    expect(
      lines({
        type: 'executor_started',
        slug: 'pinned-feature',
        engineVersionId: 'engine-v2',
        protocolVersion: 1,
        supervisorEngineVersionId: 'engine-v1',
      }),
    ).toEqual(['· executor pinned-feature started on engine-v2 (protocol 1; supervisor engine-v1)']);
  });

  it('keeps kickback and navigation_back (BACK) lines textually distinct', () => {
    const [kickbackLine] = lines({
      type: 'kickback',
      from: 'build',
      to: 'plan',
      evidence: 'AC missing',
      count: 1,
    });
    const [backLine] = lines({ type: 'navigation_back', from: 'manual_test', to: 'build' });

    expect(kickbackLine).toContain('KICKBACK');
    expect(kickbackLine).not.toContain('(operator)');

    expect(backLine).toContain('BACK');
    expect(backLine).toContain('(operator)');
    expect(backLine).not.toContain('KICKBACK');

    // \bKICKBACK\b matches only the kickback line, not the back line.
    expect(kickbackLine).toMatch(/\bKICKBACK\b/);
    expect(backLine).not.toMatch(/\bKICKBACK\b/);
  });

  it('handles every event type declared renderable by the sink registry', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, '../../src/daemon-cli.ts'), 'utf8');
    const functionStart = source.indexOf('function renderDaemonEventUnsafe(');
    const functionEnd = source.indexOf('\n}\n', functionStart);
    const functionSource = source.slice(functionStart, functionEnd);
    const handledTypes = new Set([...functionSource.matchAll(/case '([^']+)'/g)].map((match) => match[1]));

    expect(new Set(renderedEventTypes())).toEqual(handledTypes);
  });

  it('renders build_review_base as a dim freshness summary', () => {
    const fresh = lines({
      type: 'build_review_base',
      mergeBase: 'abc1234567890def',
      trackingRefSha: 'abc1234567890def',
      remoteHeadSha: 'abc1234567890def',
      fresh: true,
    });
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toContain('build_review base');
    expect(fresh[0]).toContain('abc123456789');
    expect(fresh[0]).toContain('fresh: true');

    const stale = lines({
      type: 'build_review_base',
      mergeBase: 'deadbeef0000111',
      trackingRefSha: 'deadbeef0000111',
      remoteHeadSha: '1111222233334444',
      fresh: false,
    });
    expect(stale).toHaveLength(1);
    expect(stale[0]).toContain('fresh: false');
  });

  it('renders custom-policy selection and failures with their routing context', () => {
    expect(
      lines({
        type: 'build_review_policy_resolved',
        rubric: 'security',
        lapId: 'lap-12345678',
        provider: 'codex',
        source: 'plugin',
        pluginId: 'acme:review',
        bundleDigest: 'digest',
      })[0],
    ).toContain('security policy resolved: codex plugin/acme:review');
    expect(
      lines({
        type: 'build_review_policy_failed',
        rubric: 'security',
        lapId: 'lap-12345678',
        provider: 'codex',
        stage: 'containment',
        reason: 'bubblewrap unavailable',
      })[0],
    ).toContain('security policy containment failed: bubblewrap unavailable');
  });

  it('renders each durable decision stop of a settled adjudication with its owner and case', () => {
    const rendered = lines({
      type: 'remediation_adjudication_completed',
      domain: 'build_review',
      lapId: 'lap-12345678',
      caseIds: ['case-1'],
      effectIds: [],
      decisionStops: [
        {
          caseId: 'case-1',
          owner: 'architecture',
          sourceIds: ['security:f1'],
          rationale: 'The repairs contradict the approved boundary.',
        },
      ],
    }).join('\n');
    expect(rendered).toContain('decision stop');
    expect(rendered).toContain('case-1');
    expect(rendered).toContain('architecture');
    expect(rendered).toContain('The repairs contradict the approved boundary.');
  });

  it('renders the patch-equivalent filtered-commit count alongside the base freshness summary', () => {
    expect(
      lines({
        type: 'build_review_base',
        mergeBase: 'abc1234567890def',
        trackingRefSha: 'abc1234567890def',
        remoteHeadSha: 'abc1234567890def',
        fresh: true,
        filteredCommits: [
          { sha: '111111111111111', subject: 'first equivalent change' },
          { sha: '222222222222222', subject: 'second equivalent change' },
        ],
      }),
    ).toEqual(['· build_review base abc123456789 — fresh: true; filtered 2 commits']);
  });

  it('keeps the baseline build-review base line byte-identical when no commits were filtered', () => {
    const baseEvent = {
      type: 'build_review_base',
      mergeBase: 'abc1234567890def',
      trackingRefSha: 'abc1234567890def',
      remoteHeadSha: 'abc1234567890def',
      fresh: true,
    } as const;
    const baseline = ['· build_review base abc123456789 — fresh: true'];

    expect(lines(baseEvent)).toEqual(baseline);
    expect(lines({ ...baseEvent, filteredCommits: [] })).toEqual(baseline);
  });

  it('renders conditional skips with their expression and undefined-key reason', () => {
    expect(
      lines({
        type: 'when_skip',
        step: 'manual_test',
        expression: "tier == 'S'",
      }),
    ).toEqual(["· ⊘ manual_test skipped: tier == 'S'"]);

    expect(
      lines({
        type: 'when_skip',
        step: 'build_review',
        expression: 'feature.enabled',
        undefinedKey: 'feature.enabled',
      }),
    ).toEqual(['· ⊘ build_review skipped: feature.enabled (key "feature.enabled" undefined → false)']);
  });

  it('renders exactly the previously-rendering event types plus navigation_back', () => {
    // One minimal, valid sample per ConductorEvent variant (see types/events.ts).
    // Some variants (e.g. gate_verdict) only render conditionally; the sample
    // below is chosen so it *would* render if the type is wired up, so this
    // guard fails loudly if a new/other type starts unexpectedly rendering.
    const samples: ConductorEvent[] = [
      { type: 'step_started', step: 'build', index: 0 },
      { type: 'provider_attempt_started', step: 'build', provider: { kind: 'known', id: 'claude' } },
      { type: 'step_completed', step: 'build', status: 'done' },
      { type: 'step_failed', step: 'build', error: 'boom', retryCount: 1 },
      { type: 'step_refused', step: 'build', kind: 'seal', reason: 'protected artifact changed' },
      {
        type: 'step_status_write_refused',
        field: 'manual_test',
        expected: 'skipped',
        requested: 'stale',
        intent: 'restage ship tail after build kickback',
      },
      { type: 'step_inapplicable', step: 'manual_test', reason: 'no UI', decider: 'unknown' },
      { type: 'step_inapplicable_ignored', cause: 'branch-only', step: 'manual_test' },
      { type: 'step_inapplicable_refused', step: 'manual_test', reason: 'late', priorStatus: 'done' },
      { type: 'step_retry', step: 'build', attempt: 1, maxAttempts: 3, reason: 'retry' },
      { type: 'checkpoint_reached', step: 'build' },
      { type: 'recovery_needed', step: 'build', options: ['retry'] },
      { type: 'gate_blocked', step: 'build', reason: 'blocked' },
      { type: 'tier_skip', step: 'build', tier: 'S' },
      { type: 'config_skip', step: 'build' },
      { type: 'navigation_back', from: 'manual_test', to: 'build' },
      { type: 'rate_limit', waitSeconds: 30 },
      { type: 'session_reset', reason: 'context refresh' },
      { type: 'credentials_park', reason: 'expired' },
      { type: 'feature_complete', prUrl: 'https://example.com/pr/1' },
      { type: 'dashboard_refresh' },
      { type: 'auto_heal', step: 'build', healed: 1, skipped: 0 },
      { type: 'mode_skip', step: 'build', mode: 'partial', reason: 'skip' },
      {
        type: 'build_stall',
        step: 'build',
        reason: 'no_task_progress',
        resolvedBefore: 0,
        resolvedAfter: 0,
      },
      { type: 'build_progress', step: 'build', resolved: 5, total: 21, activity: 'quiet' },
      { type: 'build_no_progress', step: 'build', quietMinutes: 15, resolved: 5, total: 21, activity: 'quiet' },
      { type: 'renderer_error', rendererName: 'tty', error: 'boom' },
      { type: 'when_skip', step: 'build', expression: '${x}', undefinedKey: 'x' },
      { type: 'parallel_started', step: 'build', branches: ['a', 'b'] },
      { type: 'parallel_completed', step: 'build', branches: ['a', 'b'] },
      { type: 'parallel_failure', step: 'build', branch: 'a', error: 'boom' },
      { type: 'gate_verdict', step: 'build', satisfied: false, reason: 'unsatisfied' },
      { type: 'kickback', from: 'prd_audit', to: 'build', count: 1 },
      { type: 'loop_halt', reason: 'stuck' },
      { type: 'halt_marker_write_failed', path: '.pipeline/HALT', reason: 'permission denied' },
      { type: 'loop_converged' },
      { type: 'rebase_noop' },
      { type: 'rebase_mergeable_skip' } as unknown as ConductorEvent,
      { type: 'rebase_changed', changedPaths: ['a.ts'] },
      { type: 'rebase_conflict_halt', reason: 'conflict', conflicts: ['a.ts'] },
      { type: 'rebase_resolution_attempt', index: 1, cap: 3 },
      { type: 'rebase_resolution_succeeded' },
      { type: 'rebase_resolution_failed' },
      { type: 'rebase_resolution_exhausted' },
      {
        type: 'ci_failed',
        prUrl: 'https://github.com/org/repo/pull/1',
        slug: 'org/repo',
        checks: ['test'],
        attempts: 1,
        phase: 'detected',
      },
      {
        type: 'build_review_base',
        mergeBase: 'abc1234567890',
        trackingRefSha: 'abc1234567890',
        remoteHeadSha: 'abc1234567890',
        fresh: true,
      },
      {
        type: 'operator_park_boundary',
        featureSlug: 'feature',
        boundary: { kind: 'step', name: 'build' },
      },
      { type: 'finish_publication_transition', phase: 'started', transition: 'ready_pr' },
      { type: 'finish_publication_blocked', condition: 'release_readiness_missing' },
      { type: 'finish_publication_disposition', disposition: 'complete' },
      {
        type: 'worktree_reclaim_reclaimed',
        slug: 'merged-feature',
        branch: 'feat/daemon-merged-feature',
        proof: 'ancestry',
      },
      { type: 'worktree_reclaim_retained', slug: 'active-feature', reason: 'in-flight' },
      {
        type: 'worktree_reclaim_failed',
        slug: 'merged-feature',
        branch: 'feat/daemon-merged-feature',
        refusal: 'branch-delete-failed',
      },
    ];

    const renderingTypes = new Set(samples.filter((event) => lines(event).length > 0).map((event) => event.type));

    const previousRenderingTypes = new Set([
      'step_started',
      'provider_attempt_started',
      'step_completed',
      'step_failed',
      'step_refused',
      'step_status_write_refused',
      'step_inapplicable',
      'step_inapplicable_ignored',
      'step_inapplicable_refused',
      'step_retry',
      'gate_verdict',
      'kickback',
      'loop_halt',
      'halt_marker_write_failed',
      'loop_converged',
      'rate_limit',
      'session_reset',
    ]);
    const expected = new Set([
      ...previousRenderingTypes,
      'navigation_back',
      'ci_failed',
      'build_progress',
      'build_no_progress',
      'build_stall',
      'renderer_error',
      'build_review_base',
      'parallel_started',
      'parallel_completed',
      'when_skip',
      'rebase_mergeable_skip',
      'rebase_conflict_halt',
      'operator_park_boundary',
      'finish_publication_transition',
      'finish_publication_blocked',
      'finish_publication_disposition',
      'worktree_reclaim_reclaimed',
      'worktree_reclaim_failed',
    ]);

    expect(renderingTypes).toEqual(expected);
  });
});
