// Covers: task:2, task:3, task:4, task:6, task:23
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Writable } from 'node:stream';
import { TerminalRenderer } from '../../src/ui/terminal-renderer.js';
import { createLiveRegion } from '../../src/ui/live-region.js';
import type { ConductorEvent, ConductState } from '../../src/types/index.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { renderedEventTypes } from '../../src/engine/event-sinks.js';
import { toProviderId } from '../../src/execution/provider-catalog.js';

const DEDICATED_RENDERER_EVENT_TYPES = new Set<ConductorEvent['type']>([
  'step_started',
  'step_completed',
  'step_failed',
  'step_interrupted',
  'step_refused',
  'github_operation_refused',
  'github_operation_failed',
  'github_write_credential_fallback',
  'step_retry',
  'feature_usage_total',
  'test_suite_verification',
  'rate_limit',
  'session_reset',
  'credentials_park_progress',
  'provider_fallback',
  'ship_validator_fallback',
  'ship_validator_handoff',
  'session_policy',
  'when_skip',
  'provider_attempt_started',
  'parallel_started',
  'parallel_completed',
  'parallel_failure',
  'tier_skip',
  'config_skip',
  'gate_blocked',
  'feature_complete',
  'dashboard_refresh',
  'checkpoint_reached',
  'build_progress',
  'unattributed_progress',
  'build_no_progress',
  'build_active_stall',
  'build_stall',
  'gate_verdict',
  'kickback',
  'loop_halt',
  'halt_marker_write_failed',
  'loop_converged',
  'renderer_error',
  'pipeline_tail_diagnostic',
  'session_command_refused',
  'github_bypass_attempt',
  'github_bypass_result',
  'github_possible_bypass',
  'session_event_delivery_diagnostic',
]);

class CaptureStream extends Writable {
  chunks: string[] = [];
  override _write(chunk: Buffer | string, _e: string, cb: (err?: Error | null) => void): void {
    this.chunks.push(chunk.toString());
    cb();
  }
  output(): string {
    return this.chunks.join('');
  }
  reset(): void {
    this.chunks = [];
  }
}

describe('TerminalRenderer', () => {
  let readStateMock: (path: string) => Promise<{ ok: true; value: ConductState }>;
  let renderer: TerminalRenderer;
  let stream: CaptureStream;

  beforeEach(() => {
    const state: ConductState = {
      feature_desc: 'Add login',
      complexity_tier: 'M',
      worktree: 'done',
      memory: 'done',
      explore: 'in_progress',
      plan: 'done',
    };

    readStateMock = vi.fn(async () => ({ ok: true as const, value: state }));
    stream = new CaptureStream();

    renderer = new TerminalRenderer({
      stateFilePath: '/tmp/test-state.json',
      featureDesc: 'Add login',
      steps: ALL_STEPS,
      readStateFn: readStateMock,
      liveRegion: createLiveRegion({ stream, forceTTY: false }),
    });
  });

  it('renders dashboard on step_completed', async () => {
    await renderer.handle({ type: 'step_completed', step: 'worktree', status: 'done' });
    const output = stream.output();
    expect(output).toContain('Conductor: Add login');
    expect(output).toContain('✓ Worktree');
  });

  it('renders dashboard on tier_skip', async () => {
    await renderer.handle({ type: 'tier_skip', step: 'conflict_check', tier: 'S' });
    expect(stream.output()).toContain('Conductor: Add login');
  });

  it('renders dashboard on config_skip', async () => {
    await renderer.handle({ type: 'config_skip', step: 'rebase' });
    expect(stream.output()).toContain('Conductor: Add login');
  });

  it('renders dashboard on gate_blocked', async () => {
    await renderer.handle({ type: 'gate_blocked', step: 'build', reason: 'missing plan' });
    expect(stream.output()).toContain('Conductor: Add login');
  });

  it('renders dashboard on feature_complete', async () => {
    await renderer.handle({ type: 'feature_complete' });
    const output = stream.output();
    expect(output).toContain('Conductor: Add login');
    expect(output).toContain('FEATURE COMPLETE');
  });

  it('prints no closeout obligation line for a completed build review stream', async () => {
    await renderer.handle({ type: 'step_started', step: 'build', index: 0 });
    await renderer.handle({ type: 'gate_verdict', step: 'build', satisfied: true });
    await renderer.handle({
      type: 'build_review_outer_verdict',
      lapId: 'lap-1',
      rawVerdict: 'PASS',
      effectiveVerdict: 'PASS',
    });
    await renderer.handle({ type: 'step_completed', step: 'build', status: 'done' });
    await renderer.handle({ type: 'feature_complete' });

    expect(stream.output()).not.toMatch(/\bcloseout\s+\w+/i);
  });

  it('feature_complete banner includes feature description and PR url when provided', async () => {
    await renderer.handle({
      type: 'feature_complete',
      featureDesc: 'Add login',
      prUrl: 'https://github.com/foo/bar/pull/42',
    });
    const output = stream.output();
    expect(output).toContain('FEATURE COMPLETE: Add login');
    expect(output).toContain('PR: https://github.com/foo/bar/pull/42');
  });

  it('prints a transient step-started line but no full dashboard', async () => {
    await renderer.handle({ type: 'step_started', step: 'explore', index: 2 });
    const output = stream.output();
    expect(output).not.toContain('Conductor: Add login');
    expect(output).toContain('▶ Explore');
  });

  it('renders dashboard_refresh even when no step event has fired', async () => {
    await renderer.handle({ type: 'dashboard_refresh' });
    expect(stream.output()).toContain('Conductor: Add login');
  });

  it('renders step_failed with error output', async () => {
    await renderer.handle({
      type: 'step_failed',
      step: 'build',
      error: 'compile error',
      retryCount: 1,
    });
    const output = stream.output();
    expect(output).toContain('STEP FAILED: build');
    expect(output).toContain('compile error');
  });

  it('renders step_retry with its progress allowance', async () => {
    await renderer.handle({
      type: 'step_retry',
      step: 'build',
      attempt: 2,
      maxAttempts: 3,
      reason: 'tasks remain',
      progressAttempt: 2,
      progressAttemptCeiling: 30,
    });

    expect(stream.output()).toContain('2/3 (progress allowance: attempt 2 of 30)');
  });

  it('renders provider fallback as a loud warning with complete diagnostics', async () => {
    await renderer.handle({
      type: 'provider_fallback',
      step: 'plan',
      failedProvider: 'codex',
      reason: 'executable not found',
      nextProvider: 'claude',
    });

    expect(stream.output()).toContain(
      '⚠ PROVIDER FALLBACK: plan — codex unavailable (executable not found); trying claude',
    );
  });

  it('renders provider starts before completion, once, for lifecycle and configured-member subjects', async () => {
    await renderer.handle({ type: 'step_started', step: 'stories', index: 0 });
    await renderer.handle({
      type: 'provider_attempt_started',
      step: 'stories',
      provider: { kind: 'known', id: 'claude' },
      model: 'opus',
    });
    await renderer.handle({ type: 'step_completed', step: 'stories', status: 'done' });

    await renderer.handle({
      type: 'provider_attempt_started',
      step: 'plan_review',
      provider: { kind: 'known', id: 'codex' },
      executionContext: {
        executionId: 'review-security',
        subject: { kind: 'configured-member', parentGroup: 'review', member: 'security' },
      },
    });

    const output = stream.output();
    expect(output).toContain('stories on claude');
    expect(output).toContain('opus');
    expect(output.indexOf('stories on claude')).toBeLessThan(output.lastIndexOf('Conductor: Add login'));
    expect(output.match(/stories on claude/g)).toHaveLength(1);
    expect(output).toContain('review / security on codex');
    expect(output).not.toContain('provider_attempt_started');
  });

  it('logs a provider start plainly while suspended and redraws the running indicator on resume', async () => {
    const ttyStream = new CaptureStream();
    const ttyRenderer = new TerminalRenderer({
      stateFilePath: '/tmp/test-state.json',
      featureDesc: 'Add login',
      steps: ALL_STEPS,
      readStateFn: readStateMock,
      liveRegion: createLiveRegion({ stream: ttyStream, forceTTY: true }),
    });

    await ttyRenderer.handle({ type: 'step_started', step: 'stories', index: 0 });
    await ttyRenderer.handle({ type: 'dashboard_refresh' });
    ttyStream.reset();
    await ttyRenderer.handle({
      type: 'provider_attempt_started',
      step: 'stories',
      provider: { kind: 'known', id: 'claude' },
    });
    await ttyRenderer.handle({ type: 'step_completed', step: 'stories', status: 'done' });

    const output = ttyStream.output();
    expect(output).toContain('▸ stories on claude\n');
    expect(output).toContain('Stories');
  });

  it('renders provider models only when present and preserves an explicit unknown provider', async () => {
    await renderer.handle({
      type: 'provider_attempt_started',
      step: 'stories',
      provider: { kind: 'known', id: 'claude' },
      model: 'opus',
    });
    await renderer.handle({
      type: 'provider_attempt_started',
      step: 'stories',
      provider: { kind: 'known', id: 'codex' },
    });
    await renderer.handle({
      type: 'provider_attempt_started',
      step: 'stories',
      provider: { kind: 'unknown' },
    });

    const output = stream.output();
    expect(output).toContain('claude (opus)');
    expect(output).toContain('stories on codex');
    expect(output).not.toContain('undefined');
    expect(output).not.toContain('null');
    expect(output).not.toContain('()');
    expect(output).toContain('stories provider unknown');
    expect(output.slice(output.lastIndexOf('stories provider unknown'))).not.toContain('claude');
  });

  it('does not render satisfied gate verdicts', async () => {
    await renderer.handle({ type: 'gate_verdict', step: 'plan', satisfied: true, reason: 'covered' });

    expect(stream.output()).toBe('');
  });

  it('does not render a reasonless satisfied gate verdict', async () => {
    await renderer.handle({ type: 'gate_verdict', step: 'plan', satisfied: true });

    expect(stream.output()).toBe('');
  });

  it('renders typed credential-park progress without a lifecycle restart', async () => {
    await renderer.handle({
      type: 'credentials_park_progress',
      provider: toProviderId('codex'),
      source: 'cached-login',
      readiness: 'unusable',
      elapsedSeconds: 3,
      nextProbeDelaySeconds: 4,
      degradation: 'credential-failure',
    });

    expect(stream.output()).toContain(
      'Codex cached-login credentials: unusable (credential-failure); waiting 3s, next check in 4s',
    );
  });

  it.each(['invalid-json', 'unsupported-schema'] as const)(
    'renders the closed %s parser rejection without raw diagnostics',
    async (parserRejection) => {
      const rawDiagnostic = 'sk-live-super-secret-token /private/codex/credentials.json';
      await renderer.handle({
        type: 'credentials_park_progress',
        provider: toProviderId('codex'),
        source: 'cached-login',
        readiness: 'probe-failed',
        elapsedSeconds: 3,
        degradation: 'probe-failure',
        probeFailureKind: 'unparseable-output',
        parserRejection,
        nextDisposition: 'trial-required',
      });

      expect(stream.output()).toContain(`probe-failure: unparseable-output, parser-rejection: ${parserRejection}`);
      expect(stream.output()).not.toContain(rawDiagnostic);
    },
  );

  it('renders only closed credential-park progress fields', async () => {
    const rawFragment = 'sk-live-super-secret-token /private/codex/credentials.json';
    await renderer.handle({
      type: 'credentials_park_progress',
      provider: toProviderId('codex'),
      source: 'cached-login',
      readiness: 'unusable',
      elapsedSeconds: 60,
      nextProbeDelaySeconds: 30,
      degradation: 'credential-failure',
    });

    expect(stream.output()).not.toContain(rawFragment);
  });

  it('reads state from file on each dashboard render', async () => {
    await renderer.handle({ type: 'step_completed', step: 'worktree', status: 'done' });
    expect(readStateMock).toHaveBeenCalledWith('/tmp/test-state.json');
  });

  it('successive dashboard updates in non-TTY mode deduplicate identical frames', async () => {
    await renderer.handle({ type: 'step_completed', step: 'worktree', status: 'done' });
    const firstLength = stream.output().length;
    await renderer.handle({ type: 'dashboard_refresh' });
    expect(stream.output().length).toBe(firstLength);
  });

  // T10 — spinner stop: stop() clears live region
  it('stop() clears the live region without throwing', () => {
    expect(() => renderer.stop()).not.toThrow();
  });

  // T10 — renderer_error events are handled gracefully
  it('logs renderer_error events as warnings', async () => {
    await renderer.handle({ type: 'renderer_error', rendererName: 'bad-renderer', error: 'boom' });
    expect(stream.output()).toContain('Renderer error [bad-renderer]: boom');
  });

  it('logs tail diagnostics without corrupt record contents', async () => {
    await renderer.handle({
      type: 'pipeline_tail_diagnostic',
      reason: 'malformed-line',
      path: '.pipeline/pipeline-events.jsonl',
      byteOffset: 42,
    });
    expect(stream.output()).toContain('Pipeline tail malformed-line: .pipeline/pipeline-events.jsonl at byte 42');
  });

  it('renders bounded managed-session occurrences with feature or project attribution', async () => {
    await renderer.handle({
      type: 'session_command_refused',
      eventId: 'refusal-1',
      sourceTime: '2026-10-02T12:00:00.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'feature', featureSlug: 'render-feature' },
      subcommand: 'finish-record',
    });
    await renderer.handle({
      type: 'github_bypass_attempt',
      eventId: 'attempt-1',
      sourceTime: '2026-10-02T12:00:01.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'feature', featureSlug: 'render-feature' },
      operation: 'issue-create',
    });
    await renderer.handle({
      type: 'github_bypass_result',
      eventId: 'result-1',
      sourceTime: '2026-10-02T12:00:02.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'feature', featureSlug: 'render-feature' },
      attemptId: 'attempt-1',
      outcome: 'cli-succeeded',
    });
    await renderer.handle({
      type: 'github_possible_bypass',
      eventId: 'possible-1',
      sourceTime: '2026-10-02T12:00:03.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'project' },
      operation: 'graphql',
    });
    await renderer.handle({
      type: 'session_event_delivery_diagnostic',
      eventId: 'delivery-1',
      sourceTime: '2026-10-02T12:00:04.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'project' },
      code: 'write-failed',
    });

    const output = stream.output();
    expect(output).toContain('render-feature');
    expect(output).toContain('finish-record');
    expect(output).toContain('issue-create');
    expect(output).toContain('attempt-1');
    expect(output).toContain('cli-succeeded');
    expect(output).toContain('project');
    expect(output).toContain('possible bypass');
    expect(output).toContain('write-failed');
    expect(output).not.toContain('verified remote mutation');
  });

  it('implements UIRenderer interface (handle + stop)', () => {
    expect(typeof renderer.handle).toBe('function');
    expect(typeof renderer.stop).toBe('function');
  });

  it('renders build tree movement only for build completion', async () => {
    await renderer.handle({
      type: 'step_completed',
      step: 'build',
      status: 'done',
      treeBefore: 'abc123456',
      treeAfter: 'abc123456',
    });
    expect(stream.output()).toContain('tree abc1234 unchanged');

    stream.reset();
    await renderer.handle({
      type: 'step_completed',
      step: 'plan',
      status: 'done',
      treeBefore: 'abc123456',
      treeAfter: 'def567890',
    });
    expect(stream.output()).not.toContain('tree abc1234');
  });

  it('renders loop-halt and convergence outcomes', async () => {
    await renderer.handle({ type: 'loop_halt', reason: 're-open cap reached' });
    await renderer.handle({ type: 'loop_converged' });

    expect(stream.output()).toContain('loop halted: re-open cap reached');
    expect(stream.output()).toContain('gate loop converged');
  });

  it('renders kickback and unsatisfied-gate details, including omitted reasons', async () => {
    await renderer.handle({ type: 'kickback', from: 'build_review', to: 'build', count: 2 });
    await renderer.handle({
      type: 'gate_verdict',
      step: 'build_review',
      satisfied: false,
      reason: 'evidence is stale',
    });
    await renderer.handle({ type: 'gate_verdict', step: 'build_review', satisfied: false });

    expect(stream.output()).toContain('kickback: build_review re-opened build (×2)');
    expect(stream.output()).toContain('gate build_review: unsatisfied — evidence is stale');
    expect(stream.output()).toContain('gate build_review: unsatisfied');
  });

  it('summarizes every renderable event without a dedicated renderer branch', async () => {
    const fallbackTypes = renderedEventTypes().filter((type) => !DEDICATED_RENDERER_EVENT_TYPES.has(type));

    for (const type of fallbackTypes) {
      stream.reset();
      await renderer.handle({ type } as ConductorEvent);
      expect(stream.output()).toContain(type);
    }
  });

  it('does not summarize non-renderable branchless events', async () => {
    await renderer.handle({ type: 'otel_spool_drop' } as ConductorEvent);

    expect(stream.output()).not.toContain('otel_spool_drop');
  });

  it('renders active build stalls with their elapsed time and selected action', async () => {
    await renderer.handle({
      type: 'build_active_stall',
      step: 'build',
      minutes: 45,
      resolved: 20,
      total: 21,
      action: 'end_attempt',
      featureSlug: 'active-build-without-commit',
    });

    expect(stream.output()).toContain('build');
    expect(stream.output()).toContain('45m');
    expect(stream.output()).toContain('end_attempt');
  });

  describe('artifact dashboard lines', () => {
    it('omits artifact lines when projectRoot is not provided', async () => {
      await renderer.handle({ type: 'step_completed', step: 'plan', status: 'done' });
      expect(stream.output()).not.toContain('.docs/plans/');
    });

    it('shows ✗ for missing artifacts when projectRoot is set', async () => {
      const { mkdtemp, rm } = await import('fs/promises');
      const { tmpdir } = await import('os');
      const { join } = await import('path');
      const root = await mkdtemp(join(tmpdir(), 'renderer-artifact-'));
      const s = new CaptureStream();
      try {
        const r2 = new TerminalRenderer({
          stateFilePath: '/tmp/test-state.json',
          featureDesc: 'Add login',
          steps: ALL_STEPS,
          readStateFn: readStateMock,
          projectRoot: root,
          liveRegion: createLiveRegion({ stream: s, forceTTY: false }),
        });
        await r2.handle({ type: 'step_completed', step: 'plan', status: 'done' });
        expect(s.output()).toContain('.docs/plans/*.md — missing');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('shows only the active feature plan when neighbouring plans make the glob ambiguous', async () => {
      const { mkdtemp, mkdir, rm, writeFile } = await import('fs/promises');
      const { tmpdir } = await import('os');
      const { join } = await import('path');
      const root = await mkdtemp(join(tmpdir(), 'renderer-artifact-scope-'));
      const s = new CaptureStream();
      try {
        await mkdir(join(root, '.docs/plans'), { recursive: true });
        await writeFile(join(root, '.docs/plans/feature-a.md'), '# Plan A\n');
        await writeFile(join(root, '.docs/plans/feature-b.md'), '# Plan B\n');
        const r2 = new TerminalRenderer({
          stateFilePath: '/tmp/test-state.json',
          featureDesc: 'feature-b',
          steps: ALL_STEPS,
          readStateFn: readStateMock,
          projectRoot: root,
          liveRegion: createLiveRegion({ stream: s, forceTTY: false }),
        });

        await r2.handle({ type: 'step_completed', step: 'plan', status: 'done' });

        const planArtifactLines = s
          .output()
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.includes('.docs/plans/'));
        expect(planArtifactLines).toEqual(['✓ .docs/plans/feature-b.md']);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
