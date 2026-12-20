// `ai-conductor compose` command handler (Phase 9.3, ADR-008 conformance rework).
//
// AGENT-HOSTED EXECUTION MODEL (ADR-008):
//   The composer subsystem is driven by the /composer host-agent skill in an interactive
//   host session. The bare `ai-conductor compose` command is the FRONT DOOR: it launches
//   an interactive host session (stdio inherited, operator present),
//   dropping the operator into the human-in-the-loop idea→spec loop. This is NOT the
//   forbidden headless subprocess substrate — that was doing autonomous
//   routing/authoring (ADR-008 removes it). Launching an interactive, operator-driven
//   session is the entrypoint, not automation; routing/authoring still happen in-chat.
//
//   The remaining subcommands are DETERMINISTIC CLI PRIMITIVES the host-agent skill
//   calls from in-chat reasoning — no Node readline REPL, no spawned subprocess for
//   routing/authoring.
//
// Subcommands:
//   ai-conductor compose                → {kind:'launch'}   — launch interactive host /composer
//   ai-conductor compose projects       → {kind:'projects'} — list registry to stdout as JSON
//   ai-conductor compose land           → {kind:'land'}     — commit pre-written artifacts to spec branch
//   ai-conductor compose handoff        → {kind:'handoff'}  — open spec PR + ensureRunning
//   (malformed subcommand / missing flags → {kind:'guide'} — print usage)

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execa } from 'execa';
import { createRegistryReader } from './registry.js';
import { ConductorEventEmitter } from './conductor-event-emitter.js';
import { EventPersister } from './event-persister.js';
import { resolveEngineerDir } from './engineer-store.js';
import { resolveTargetRepo, TargetPathMissingError } from './engineer/target.js';
import { classifyLandGateRejection, LandGateError, landSpec, type LandSpecResult } from './engineer/land-spec.js';
import { loadConfig, loadMergedConfig, validateConfig, type ConfigResult } from './config.js';
import { readUserConfig } from './user-config.js';
import { readMachineOwnerConfig } from './owner-gate/machine-identity.js';
import { resolveDaemonOwner } from './owner-gate/identity.js';
import { findExistingSpecPullRequest, openSpecPr, type HandoffDeps } from './engineer/handoff.js';
import {
  CheckpointPublicationError,
  checkpointComposerRun,
  type CheckpointDeps,
} from './engineer/checkpoint.js';
import { resolveIdeaFiles } from './engineer/spec-change-set.js';
import { parseRunRecord, serializeRunRecord, summarizeRun } from './engineer/run-record.js';
import { parseResumeTarget, resumeComposerRun, resumeOwnershipMode, type ResumeTarget } from './engineer/resume.js';
import { writeIntakeMarker } from './engineer/intake-marker.js';
import { resolveBoundaryProvider, type BoundaryChoice } from './engineer/launch-boundary.js';
import { ensureWorktree } from './worktree-shared.js';
import { isSpecSlug } from './engineer/spec-branch.js';
import { createEngineerWorktree, removeEngineerWorktree } from './engineer/worktree-authoring.js';
import { INTAKE_OUTCOMES_RELATIVE_PATH, readStagedIntakeOutcomes } from './engineer/outcome-staging.js';
import { ensureRunning, type EnsureRunningOpts } from './daemon-lock.js';
// The CLI is the composition root for the github-issues intake adapter used by
// deterministic engineer commands and the interactive launch pre-poll.
import { brainLoopAlive } from './engineer/brain-liveness.js';
import { CorruptLedgerError, createLedger, type LedgerEntry } from './engineer/intake/ledger.js';
import { createFileQueue, type IntakeQueue } from './engineer/intake/queue.js';
import {
  createGithubIntakeAuthorization,
  createGithubIssuesAdapter,
  fetchSanitizedIssueBody,
  GITHUB_ISSUES_SOURCE,
  HANDLED_LABEL,
} from './engineer/intake/github-issues.js';
import { createTerminalGithubOperationConfirmation } from './github-operation-terminal-confirmation.js';
import {
  requestExplicitGithubOperationApproval,
  type InteractiveGithubOperationConfirmation,
} from './github-operation-approval.js';
import {
  createIntakeBackendComposite,
  type IntakeBackend,
  type IntakeEventEmitter,
} from './intake-backend-composite.js';
import { resolveTrackerSelection } from './tracker-selection.js';
import { reportRouted, reportDone } from './engineer/intake/writeback.js';
import { makeProductionGit, type GitRunner } from './pr-labels.js';
import { withDaemonCoAuthorTrailer } from './bot-co-author.js';
import { claimUnblocked, resolveClaimBands, type DependencyClaimQueue } from './engineer/intake/dependency-claim.js';
import type { Envelope } from './engineer/intake/port.js';
import { createBlockerResolver } from './blocker-resolver.js';
import { createOrderingSource } from './ordering-source.js';
import { createDeliveryGuardedQueue, getIssueState } from './engineer/intake/delivery-guard.js';
import { INTAKE_CLAIM_LEASE_WAIT_MS, withIntakeClaimLease } from './engineer/intake/claim-lease.js';
import { reconcileStrandedClaims } from './engineer/intake/reconcile-strands.js';
import { isStaleClaim } from './engineer/intake/stale-claim.js';
import { resolveStaleClaimWindowMs } from './resolved-config.js';
import { parseSourceRef } from './engineer/intake/source-ref.js';
import { splitOwnerRepo } from './engineer/source-ref.js';
import { createDependencyLinks, runMigration } from './engineer/issue-dep-migration.js';
import {
  createGithubTrackerClient,
  createGuardedGithubOperationRunner,
  GithubTrackerOperationRefusalError,
  makeProductionGh,
  runTrackerAmbientRead,
  runTrackerGraphqlRead,
  runTrackerRepositoryRead,
  type GhRunner,
  type TrackerClient,
} from './tracker-client.js';
import { sweepDependencyDrift, type DependencyDriftResult } from './engineer/dependency-reconciler.js';
import type { GithubOperationEventEmitter } from './github-operations.js';
import { bindMutationToPullRequest } from './ship-draft-pr.js';
import { executeGithubOperation } from './github-operations.js';
import { executeRemoteGit } from './remote-git-operations.js';
import type { OwnerResolution } from './owner-gate/identity.js';
import { GH_VERSION_FLOOR, probeGhVersion, type GhVersionFloorVerdict } from './gh-version-floor.js';
import {
  BUILT_IN_PROVIDERS,
  DEFAULT_PROVIDER,
  requireProviderCapability,
  resolveProviderExecutable,
  supportsProviderCapability,
  type BuiltInProviderId,
} from '../execution/provider-catalog.js';
import { resolveComposeLaunchHost } from './compose-launch-host.js';
import { resolveHarnessRoot } from './install-freshness.js';
import { resolveSkillName } from './skill-names.js';
import { PluginRegistry } from './plugin-registry.js';
import { registerBuiltInLlmProviders } from './builtin-llm-providers.js';
import { createProviderRuntimeSet } from './provider-runtime.js';
import { ProviderSessionStore } from './provider-session.js';
import {
  acknowledgePlanReviewChanges,
  acceptPlanReviewFinding,
  runPlanReview,
  type RunPlanReviewInput,
} from './plan-review-runner.js';
import { labelComposerPane, type PaneLabelRunner } from './engineer/pane-label.js';
import {
  gitRefManifestSource,
  MalformedFeatureManifestError,
  resolveFeatureArtifact,
} from './feature-manifest-source.js';

// ── Dispatch descriptor ───────────────────────────────────────────────────────

type EngineerDispatchDescriptor =
  | { kind: 'launch'; idea?: string; provider?: string }
  | { kind: 'launch-usage'; flag: '--provider' }
  | { kind: 'guide' }
  | { kind: 'projects' }
  | { kind: 'dep-audit'; project: string }
  | { kind: 'worktree'; project: string; idea: string; sourceRef?: string; body?: string }
  | { kind: 'phase'; worktree: string; phase: string }
  | {
      kind: 'land';
      project: string;
      idea: string;
      worktree: string;
      sourceRef?: string;
      dependsOn?: string[];
      declinedDependencies?: string[];
      skipDependencyCheck?: string;
    }
  | { kind: 'handoff'; project: string; branch: string; worktree: string; sourceRef?: string }
  | { kind: 'checkpoint'; worktree: string; step: string; state: 'accepted' | 'draft'; notesFile?: string }
  | { kind: 'resume'; target: string; provider?: string; project?: string }
  | {
      kind: 'plan-review';
      project: string;
      worktree: string;
      sourceRef?: string;
      accept?: string;
      acknowledge?: true;
      reason?: string;
      maxPromptChars?: number;
      invalidMaxPromptChars?: true;
    }
  | { kind: 'poll' }
  | { kind: 'claim' }
  | { kind: 'forget'; sourceRef: string; resolvedBy?: string }
  | { kind: 'unclaim'; sourceRef: string }
  | { kind: 'requeue'; stale: true; olderThan?: string }
  | { kind: 'resolve'; sourceRef: string; prUrl: string; branch?: string }
  | { kind: 'migrate-issue-deps'; confirm: boolean }
  | { kind: 'reject'; sub: string; flag: string }
  | { kind: 'help'; topic: string };

/**
 * The legacy verb is dispatch metadata, deliberately non-enumerable so the
 * established descriptor data contract remains unchanged for callers.
 */
export type EngineerDispatch = EngineerDispatchDescriptor & {
  readonly invokedVerb?: 'engineer';
};

/** Single source of truth for the known deterministic subcommands (#524). */
export const ENGINEER_SUBCOMMANDS = [
  'projects',
  'dep-audit',
  'worktree',
  'phase',
  'land',
  'handoff',
  'checkpoint',
  'resume',
  'plan-review',
  'poll',
  'claim',
  'forget',
  'unclaim',
  'requeue',
  'resolve',
  'migrate-issue-deps',
] as const;

/** Resolve the authored feature identity from the engineer worktree's spec branch. */
async function resolvePlanReviewFeatureSlug(worktree: string): Promise<string | undefined> {
  const result = await execa('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
    cwd: worktree,
    reject: false,
  });
  if (result.exitCode !== 0) return undefined;
  const branch = result.stdout.trim();
  if (!branch.startsWith('spec/')) return undefined;
  const slug = branch.slice('spec/'.length);
  return isSpecSlug(slug) ? slug : undefined;
}

async function labelPrimitivePane(
  worktree: string,
  phase: string,
  opts: DispatchEngineerOpts,
  warn: (line: string) => void,
): Promise<void> {
  if (!opts.paneLabelRunner) return;
  const slug = await (opts.resolvePlanReviewFeatureSlug ?? resolvePlanReviewFeatureSlug)(worktree);
  if (!slug) return;
  await labelComposerPane({
    slug,
    phase,
    env: opts.env ?? process.env,
    run: opts.paneLabelRunner,
    warn,
  });
}

// ── Subcommand detection ──────────────────────────────────────────────────────

/**
 * Parse process.argv into an EngineerDispatch descriptor, or return null if
 * argv[2] is neither 'engineer' nor 'compose'.
 *
 * Subcommand grammar (argv[3]):
 *   absent / undefined   → {kind:'launch'}   (drop into an interactive host /composer)
 *   'projects'           → {kind:'projects'}
 *   'land'               → {kind:'land', project, idea}  (--project <n> --idea <i>)
 *   'handoff'            → {kind:'handoff', project, branch}  (--project <n> --branch <b>)
 *   malformed / missing-flags → {kind:'guide'}  (print usage)
 */
/** First argv token (from index 4) starting with `--` that isn't in `allowed`
 * and isn't `--help`/`-h` (already handled earlier) — or null if none. */
function findUnknownFlag(argv: string[], allowed: string[]): string | null {
  for (let i = 4; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--') && tok !== '--help' && !allowed.includes(tok)) return tok;
  }
  return null;
}

/** Flags accepted by `compose worktree`; shared with its help contract. */
export const WORKTREE_ACCEPTED_FLAGS = ['--project', '--idea', '--source-ref', '--body'] as const;

function parseEngineerCommand(argv: string[]): EngineerDispatchDescriptor | null {
  // argv is process.argv: [node, entry, sub, ...]
  const sub = argv[2];
  if (sub !== 'engineer' && sub !== 'compose') return null;

  const subCmd = argv[3];

  if (!subCmd || subCmd === '') {
    // Bare `ai-conductor compose` → launch the interactive host-agent loop.
    return { kind: 'launch' };
  }

  // #524: --help/-h MUST be checked BEFORE any subcommand's own dispatch logic —
  // mirrors the `daemon --help` guard in index.ts:378-388 (same failure class:
  // otherwise the flag is silently ignored and the subcommand actually executes).
  const KNOWN_SUBCOMMANDS = new Set<string>(ENGINEER_SUBCOMMANDS);
  if (KNOWN_SUBCOMMANDS.has(subCmd) && argv.slice(4).some((a) => a === '--help' || a === '-h')) {
    return { kind: 'help', topic: subCmd };
  }

  if (subCmd === 'projects') {
    const unk = findUnknownFlag(argv, []);
    if (unk) return { kind: 'reject', sub: 'projects', flag: unk };
    return { kind: 'projects' };
  }

  if (subCmd === 'dep-audit') {
    const project = parseFlag(argv, '--project');
    if (!project) return { kind: 'guide' };
    const unk = findUnknownFlag(argv, ['--project']);
    if (unk) return { kind: 'reject', sub: 'dep-audit', flag: unk };
    return { kind: 'dep-audit', project };
  }

  if (subCmd === 'worktree') {
    // `ai-conductor engineer worktree --project <n> --idea "<i>"` — create the per-idea
    // worktree for authoring; prints `{ slug, branch, worktreePath, reconcile }`.
    const project = parseFlag(argv, '--project');
    const idea = parseFlag(argv, '--idea');
    if (!project || !idea) {
      return { kind: 'guide' };
    }
    // Optional intake claim context (Task 1): present when the idea came from an
    // intake envelope (github-issues) — carries the Desired-outcome bullets to
    // stage into the worktree's .pipeline/ BEFORE any DECIDE artifact is authored.
    // Absent for human-typed ideas (no staging, no error — Story 1 negative path).
    const sourceRef = parseFlag(argv, '--source-ref') ?? undefined;
    const body = parseFlag(argv, '--body') ?? undefined;
    const unk = findUnknownFlag(argv, [...WORKTREE_ACCEPTED_FLAGS]);
    if (unk) return { kind: 'reject', sub: 'worktree', flag: unk };
    return { kind: 'worktree', project, idea, sourceRef, body };
  }

  if (subCmd === 'phase') {
    const worktree = parseFlag(argv, '--worktree');
    const phase = parseOptionalFlagPreservingEmpty(argv, '--phase');
    if (!worktree || phase === undefined) return { kind: 'guide' };
    const unk = findUnknownFlag(argv, ['--worktree', '--phase']);
    if (unk) return { kind: 'reject', sub: 'phase', flag: unk };
    return { kind: 'phase', worktree, phase };
  }

  if (subCmd === 'land') {
    const project = parseFlag(argv, '--project');
    const idea = parseFlag(argv, '--idea');
    const worktree = parseFlag(argv, '--worktree');
    if (!project || !idea || !worktree) {
      // Missing required flags — treat as guide. `--worktree` is REQUIRED: landSpec
      // never falls back to the primary checkout (strict isolation, FR-7).
      return { kind: 'guide' };
    }
    // Optional intake write-back anchor — present when the idea came from an
    // intake envelope (github-issues). Absent for human-typed ideas.
    const sourceRef = parseFlag(argv, '--source-ref') ?? undefined;
    const dependsOn = parseRepeatableFlag(argv, '--depends-on');
    const declinedDependencies = parseRepeatableFlag(argv, '--decline-dependency');
    const skipDependencyCheck = parseOptionalFlagPreservingEmpty(argv, '--skip-dependency-check');
    const unk = findUnknownFlag(argv, [
      '--project',
      '--idea',
      '--worktree',
      '--source-ref',
      '--depends-on',
      '--decline-dependency',
      '--skip-dependency-check',
    ]);
    if (unk) return { kind: 'reject', sub: 'land', flag: unk };
    return {
      kind: 'land',
      project,
      idea,
      worktree,
      sourceRef,
      // Keep the established descriptor shape for callers that do not use
      // dependency decisions; the fields are additive only when supplied.
      ...(dependsOn.length === 0 ? {} : { dependsOn }),
      ...(declinedDependencies.length === 0 ? {} : { declinedDependencies }),
      ...(skipDependencyCheck === undefined ? {} : { skipDependencyCheck }),
    };
  }

  if (subCmd === 'handoff') {
    const project = parseFlag(argv, '--project');
    const branch = parseFlag(argv, '--branch');
    const worktree = parseFlag(argv, '--worktree');
    if (!project || !branch || !worktree) {
      return { kind: 'guide' };
    }
    const sourceRef = parseFlag(argv, '--source-ref') ?? undefined;
    const unk = findUnknownFlag(argv, ['--project', '--branch', '--worktree', '--source-ref']);
    if (unk) return { kind: 'reject', sub: 'handoff', flag: unk };
    return { kind: 'handoff', project, branch, worktree, sourceRef };
  }

  if (subCmd === 'checkpoint') {
    const worktree = parseFlag(argv, '--worktree');
    const step = parseFlag(argv, '--step');
    const accept = argv.includes('--accept');
    const draft = argv.includes('--draft');
    const notesFile = parseFlag(argv, '--notes-file') ?? undefined;
    if (!worktree || !step || accept === draft) return { kind: 'guide' };
    const unk = findUnknownFlag(argv, ['--worktree', '--step', '--accept', '--draft', '--notes-file']);
    if (unk) return { kind: 'reject', sub: 'checkpoint', flag: unk };
    return {
      kind: 'checkpoint',
      worktree,
      step,
      state: accept ? 'accepted' : 'draft',
      ...(notesFile ? { notesFile } : {}),
    };
  }

  if (subCmd === 'resume') {
    const target = argv[4];
    if (!target || target.startsWith('--')) return { kind: 'guide' };
    const provider = parseFlag(argv, '--provider') ?? undefined;
    const project = parseFlag(argv, '--project') ?? undefined;
    const unk = findUnknownFlag(argv, ['--provider', '--project']);
    if (unk) return { kind: 'reject', sub: 'resume', flag: unk };
    return { kind: 'resume', target, ...(provider ? { provider } : {}), ...(project ? { project } : {}) };
  }

  if (subCmd === 'plan-review') {
    const project = parseFlag(argv, '--project');
    const worktree = parseFlag(argv, '--worktree');
    if (!project || !worktree) return { kind: 'guide' };
    const sourceRef = parseFlag(argv, '--source-ref') ?? undefined;
    const accept = parseFlag(argv, '--accept') ?? undefined;
    const acknowledge = argv.includes('--acknowledge') || undefined;
    const reason = parseFlag(argv, '--reason') ?? undefined;
    const maxPromptCharsRaw = parseFlag(argv, '--max-prompt-chars');
    const maxPromptChars = maxPromptCharsRaw === null ? undefined : Number(maxPromptCharsRaw);
    const invalidMaxPromptChars =
      maxPromptCharsRaw !== null &&
      (maxPromptChars === undefined || !Number.isInteger(maxPromptChars) || maxPromptChars <= 0);
    if (accept && acknowledge) return { kind: 'guide' };
    const unk = findUnknownFlag(argv, [
      '--project',
      '--worktree',
      '--source-ref',
      '--accept',
      '--acknowledge',
      '--reason',
      '--max-prompt-chars',
    ]);
    if (unk) return { kind: 'reject', sub: 'plan-review', flag: unk };
    return {
      kind: 'plan-review',
      project,
      worktree,
      sourceRef,
      ...(accept ? { accept } : {}),
      ...(acknowledge ? { acknowledge } : {}),
      ...(reason ? { reason } : {}),
      ...(invalidMaxPromptChars
        ? { invalidMaxPromptChars: true }
        : maxPromptChars === undefined
          ? {}
          : { maxPromptChars }),
    };
  }

  if (subCmd === 'poll') {
    // `ai-conductor engineer poll` — poll intake sources and enqueue; no routing/process.
    const unk = findUnknownFlag(argv, []);
    if (unk) return { kind: 'reject', sub: 'poll', flag: unk };
    return { kind: 'poll' };
  }

  if (subCmd === 'claim') {
    // `ai-conductor engineer claim` — atomically dequeue the oldest pending idea.
    const unk = findUnknownFlag(argv, []);
    if (unk) return { kind: 'reject', sub: 'claim', flag: unk };
    return { kind: 'claim' };
  }

  if (subCmd === 'forget') {
    // `ai-conductor engineer forget <sourceRef> [--resolved-by <reference>]` — drop a
    // ledger entry + strip the label, optionally recording resolution evidence.
    const sourceRef = argv[4];
    if (!sourceRef || !sourceRef.trim() || sourceRef.startsWith('--')) {
      return { kind: 'guide' };
    }
    const resolvedBy = parseFlag(argv, '--resolved-by');
    if (argv.includes('--resolved-by') && (!resolvedBy || !resolvedBy.trim())) {
      return { kind: 'guide' };
    }
    const unk = findUnknownFlag(argv, ['--resolved-by']);
    if (unk) return { kind: 'reject', sub: 'forget', flag: unk };
    return resolvedBy ? { kind: 'forget', sourceRef, resolvedBy } : { kind: 'forget', sourceRef };
  }

  if (subCmd === 'unclaim') {
    // `ai-conductor engineer unclaim <sourceRef>` — requeue a claimed ledger entry
    // back to pending (single-idea recovery, FR-5).
    const sourceRef = argv[4];
    if (!sourceRef || sourceRef.startsWith('--')) {
      return { kind: 'guide' };
    }
    const unk = findUnknownFlag(argv, []);
    if (unk) return { kind: 'reject', sub: 'unclaim', flag: unk };
    return { kind: 'unclaim', sourceRef };
  }

  if (subCmd === 'requeue') {
    // `ai-conductor engineer requeue --stale [--older-than <dur>]` — bulk recovery
    // of stranded `claimed` ledger entries (FR-8). `--stale` is required to
    // invoke this mode; `--older-than` overrides the resolved stale-claim window.
    if (!argv.includes('--stale')) {
      return { kind: 'guide' };
    }
    const unk = findUnknownFlag(argv, ['--stale', '--older-than']);
    if (unk) return { kind: 'reject', sub: 'requeue', flag: unk };
    const olderThan = parseFlag(argv, '--older-than') ?? undefined;
    return { kind: 'requeue', stale: true, olderThan };
  }

  if (subCmd === 'resolve') {
    // `ai-conductor engineer resolve <sourceRef> --pr-url <url> [--branch <b>]` — mark
    // a claimed entry as delivered when write-back fails. Recovers from the stranded
    // state (claimed + no prUrl) by stamping prUrl + optional branch evidence.
    // The sourceRef is the first positional arg that doesn't start with --.
    let sourceRef: string | null = null;
    for (let i = 4; i < argv.length; i++) {
      if (!argv[i].startsWith('--')) {
        sourceRef = argv[i];
        break;
      }
      // Skip flag values (if argv[i] is a flag, skip the value too)
      if (argv[i].startsWith('--') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        i += 1;
      }
    }
    if (!sourceRef) {
      return { kind: 'guide' };
    }
    const prUrl = parseFlag(argv, '--pr-url');
    if (!prUrl) {
      return { kind: 'guide' };
    }
    const branch = parseFlag(argv, '--branch') ?? undefined;
    const unk = findUnknownFlag(argv, ['--pr-url', '--branch']);
    if (unk) return { kind: 'reject', sub: 'resolve', flag: unk };
    return { kind: 'resolve', sourceRef, prUrl, branch };
  }

  if (subCmd === 'migrate-issue-deps') {
    // `ai-conductor engineer migrate-issue-deps [--confirm]` — one-time prose→link
    // migration (Task 22-25). Dry-run by default (proposal only, zero writes);
    // `--confirm` applies via the GET-before-POST writer.
    const unk = findUnknownFlag(argv, ['--confirm']);
    if (unk) return { kind: 'reject', sub: 'migrate-issue-deps', flag: unk };
    const confirm = argv.includes('--confirm');
    return { kind: 'migrate-issue-deps', confirm };
  }

  // `ai-conductor engineer [--provider <id>] [--idea "<text>"]` — launch driving
  // an optional provider and/or specific idea. Flag order is deliberately free.
  if (subCmd === '--idea' || subCmd === '--provider') {
    const idea = parseFlag(argv, '--idea');
    const provider = parseFlag(argv, '--provider');
    if (argv.includes('--provider') && !provider) return { kind: 'launch-usage', flag: '--provider' };
    if (subCmd === '--idea' && !idea) return { kind: 'guide' };
    return {
      kind: 'launch',
      ...(idea ? { idea } : {}),
      ...(provider ? { provider } : {}),
    };
  }

  // A bare non-flag positional is free-text idea input:
  //   `ai-conductor engineer add a /healthz endpoint`
  // (Recognized subcommands are handled above, so this cannot shadow them.)
  if (!subCmd.startsWith('--')) {
    const idea = argv.slice(3).join(' ').trim();
    if (idea) return { kind: 'launch', idea };
  }

  // Unknown flag-form / empty — treat as guide.
  return { kind: 'guide' };
}

/**
 * Parse the compose/engineer command once, retaining legacy-verb provenance for
 * the dispatcher without changing the enumerable descriptor data contract.
 */
export function detectEngineerCommand(argv: string[]): EngineerDispatch | null {
  const dispatch = parseEngineerCommand(argv);
  if (!dispatch || argv[2] !== 'engineer') return dispatch;

  return Object.defineProperty(dispatch, 'invokedVerb', {
    value: 'engineer',
  });
}

/**
 * Parse a simple duration string (e.g. "24h", "2d", "30m") into milliseconds.
 * Returns null for omitted or unparseable input so callers can distinguish an
 * absent optional flag from a malformed supplied value.
 */
function parseDurationMs(input: string | undefined): number | null {
  if (!input) return null;
  const m = /^(\d+)\s*(ms|s|m|h|d)$/.exec(input.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 0) return null;
  const unit = m[2];
  const perUnitMs: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return n * perUnitMs[unit];
}

/**
 * Reconstruct the minimal queue envelope for a ledger entry recovered outside
 * the normal claim-time reap. The original was acked at claim time and polling
 * intentionally suppresses ledger-known refs, so moving the ledger back to
 * pending alone would strand the idea. `capturedAt` retains its FIFO position.
 */
async function enqueueRecoveredEnvelope(
  queue: IntakeQueue,
  entry: LedgerEntry,
  nowMs: number = Date.now(),
): Promise<void> {
  const alreadyQueued = (await queue.list()).some(
    (envelope) => envelope.source === entry.source && envelope.sourceRef === entry.sourceRef,
  );
  if (alreadyQueued) return;

  await queue.enqueue({
    id: `recovered:${entry.source}:${entry.sourceRef}`,
    source: entry.source,
    sourceRef: entry.sourceRef,
    text: `[recovered stale claim] ${entry.sourceRef}`,
    status: 'pending',
    receivedAt: entry.capturedAt ?? new Date(nowMs).toISOString(),
  });
}

/** Parse the value of a named flag (e.g. --project foo) from an argv array. */
// Sanitize a sourceRef for use as a claim-record filename — non-alnum chars become `-`.
function sanitizeSourceRefForFile(sourceRef: string): string {
  return sourceRef.replace(/[^a-zA-Z0-9]/g, '-');
}

function claimRecordPath(engDir: string, sourceRef: string): string {
  return join(engDir, 'claims', `${sanitizeSourceRefForFile(sourceRef)}.json`);
}

/**
 * Persist a claim record `{ sourceRef, body }` so a later `engineer worktree
 * --source-ref <ref>` call (with no `--body`) can resolve the Desired-outcome body
 * threaded through claim → worktree (FR-13). Best-effort — a write failure must never
 * fail the claim itself.
 */
async function persistClaimRecord(
  engDir: string,
  sourceRef: string | null | undefined,
  body: string | null | undefined,
  inbound?: Envelope['inbound'],
): Promise<void> {
  if (!sourceRef) return;
  try {
    const dir = join(engDir, 'claims');
    await mkdir(dir, { recursive: true });
    await writeFile(
      claimRecordPath(engDir, sourceRef),
      JSON.stringify({ sourceRef, body: body ?? null, inbound }),
      'utf8',
    );
  } catch {
    // Best-effort — degrade to no staging at worktree time (matches the chat-origin
    // negative path in worktree-authoring.ts).
  }
}

/**
 * Load a persisted claim record for `sourceRef`. Returns `null` (never throws) when the
 * record is missing or unreadable — the caller degrades to no body/staging, matching the
 * existing chat-origin negative-path behavior.
 */
async function loadClaimRecord(
  engDir: string,
  sourceRef: string,
): Promise<{ sourceRef: string; body: string | null; inbound?: Envelope['inbound'] } | null> {
  try {
    const raw = await readFile(claimRecordPath(engDir, sourceRef), 'utf8');
    const parsed = JSON.parse(raw) as { sourceRef?: string; body?: string | null; inbound?: Envelope['inbound'] };
    if (typeof parsed.sourceRef !== 'string') return null;
    return {
      sourceRef: parsed.sourceRef,
      body: typeof parsed.body === 'string' ? parsed.body : null,
      inbound: parsed.inbound,
    };
  } catch {
    return null;
  }
}

function parseFlag(argv: string[], flag: string): string | null {
  const idx = argv.indexOf(flag);
  if (idx === -1 || idx >= argv.length - 1) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('--')) return null;
  return val;
}

/** Values may repeat for decision flags. Unlike parseFlag this deliberately
 * preserves an empty value: landSpec owns the closed-gate validation and event. */
function parseRepeatableFlag(argv: string[], flag: string): string[] {
  const values: string[] = [];
  for (let index = 4; index < argv.length; index++) {
    if (argv[index] !== flag) continue;
    const value = argv[index + 1];
    if (value !== undefined && !value.startsWith('--')) values.push(value);
  }
  return values;
}

function parseOptionalFlagPreservingEmpty(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1 || index >= argv.length - 1) return undefined;
  const value = argv[index + 1];
  return value.startsWith('--') ? undefined : value;
}

// ── Optional IO/deps injection (for tests) ────────────────────────────────────

/**
 * Injectable IO/deps for dispatchEngineer.
 * Production callers omit this and the defaults are used (stdout/stderr).
 * Tests inject print/printErr/gh/ensureRunningLaunch to avoid real I/O.
 */
export interface DispatchEngineerOpts {
  /** Skill tree used to resolve the host-visible composer name. */
  skillNameRoot?: string | null;
  /** Override the registry path (for tests). */
  registryPath?: string;
  /** Override the engineer dir (for tests). */
  engineerDir?: string;
  /** Bound the intake claim lease wait; production uses the five-minute default. */
  intakeClaimLeaseWaitMs?: number;
  /** Injectable intake queue for claim recovery fault tests; production creates the inbox queue. */
  intakeFileQueue?: IntakeQueue;
  /** Print to stdout (default: process.stdout.write). */
  print?: (s: string) => void;
  /** Print to stderr (default: process.stderr.write). */
  printErr?: (s: string) => void;
  /** Optional pane-label process seam; only production injects the real runner. */
  paneLabelRunner?: PaneLabelRunner;
  /** Test seam for the checked-out spec branch lookup used by `compose phase`. */
  resolvePlanReviewFeatureSlug?: (worktree: string) => Promise<string | undefined>;
  /** Injected gh runner (for tests). */
  gh?: GhRunner;
  /** Injectable canonical tracker seam for `compose dep-audit`. */
  createDependencyTracker?: () => Pick<TrackerClient, 'listOpenIssues' | 'getBlockedBy'>;
  /** Test seam for fresh machine identity used by independently authorized intake writes. */
  intakeResolveActor?: () => Promise<OwnerResolution>;
  /** Existing event spine for intake mutation fallback telemetry. */
  events?: IntakeEventEmitter;
  /** Machine-level gh capability probe; injectable so entry refusal is testable. */
  probeGhVersion?: () => Promise<GhVersionFloorVerdict>;
  /** Injected git runner (for tests). */
  git?: GitRunner;
  /** Task 3 local-checkpoint seam; production uses checkpointComposerRun. */
  checkpoint?: (request: {
    worktree: string;
    step: string;
    state: 'accepted' | 'draft';
    notesFile?: string;
    provider?: string;
  }) => Promise<{ slug: string; state: 'accepted' | 'draft'; committed: boolean; published: boolean; prUrl?: string }>;
  /** Machine-owner seam for deterministic checkpoint tests; production resolves the local machine identity. */
  resolveCheckpointOwner?: () => Promise<OwnerResolution>;
  /** Resume boundary seam. */
  resume?: (request: {
    target: string;
    provider?: string;
    project?: string;
  }) => Promise<{ worktree: string; context: unknown }>;
  /** Machine-owner seam for deterministic resume tests; production resolves the local machine identity. */
  resolveResumeOwner?: () => Promise<OwnerResolution>;
  /** Explicit take-over approval for a foreign Composer run. */
  confirmComposerTakeover?: (input: { previousOwner: string; branch: string }) => boolean | Promise<boolean>;
  /** Choice for dirty/local-ahead Composer resume worktrees. */
  chooseComposerLocalState?: (input: {
    dirtyDocs: readonly string[];
    unpushedCommits: readonly string[];
  }) => 'keep-local' | 'discard-local' | Promise<'keep-local' | 'discard-local'>;
  /** Task 16 handoff-publication seam; production derives this from current machine evidence. */
  handoffPublication?: HandoffDeps['publication'];
  /** Injected ensureRunning launch spy (for tests). */
  ensureRunningLaunch?: (repoPath: string) => void | Promise<void>;
  /** Test-only overrides passed through the real ensureRunning path. */
  ensureRunningOpts?: Omit<EnsureRunningOpts, 'onReclaim'>;
  /**
   * Injected interactive launcher (for tests). When provided, the 'launch' kind
   * calls this instead of spawning a real host process and returns its exit code.
   * Receives the resolved one-shot idea (CLI-supplied) for the first session, if any.
   */
  launchInteractive?: (idea?: string) => number | Promise<number>;
  /** Load the merged configuration for the directory from which launch was requested. */
  loadLaunchConfig?: (launchingDirectory: string) => Promise<ConfigResult>;
  /** Spawn the selected interactive host; injectable so tests never launch a real host. */
  spawnHost?: (executable: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<number>;
  /** Whether stdin and stdout are attached to an operator terminal. */
  isAttachedTerminal?: () => boolean;
  /** Interactive approval boundary for guarded intake writes. */
  githubOperationConfirmation?: InteractiveGithubOperationConfirmation;
  /** Environment used to form host-owned interactive argv. */
  env?: NodeJS.ProcessEnv;
  /** Injectable reviewer executor for the deterministic plan-review boundary. */
  providerExecutor?: RunPlanReviewInput['providerExecutor'];
  /** Injectable plan-review runner so command wiring can be asserted without a provider call. */
  runPlanReview?: typeof runPlanReview;
  /**
   * Injected pre-poll hook (for tests). When provided, the 'launch' kind calls this
   * before each fresh session (unless a CLI idea was supplied) to prime the intake
   * inbox, and prints `Intake: N issue(s) queued.` for N>0. Defaults to a real
   * github-issues sweep ONLY on the production spawn path (i.e. when launchInteractive
   * is NOT injected), so tests that stub the launcher never hit the network.
   */
  prePoll?: () => number | Promise<number>;
  /**
   * Injected brain-loop liveness check (for tests). When it returns true, the
   * production default `prePoll` is skipped entirely (the launcher defers to the
   * live brain loop — single-writer gate). Defaults to the real `brainLoopAlive()`
   * (pidfile or `cc-brain-*` tmux session). Ignored when `prePoll` is injected
   * directly.
   */
  brainLoopAlive?: () => boolean;
  /**
   * Whether we are already inside the legacy default host session.
   * When true, the 'launch' kind prints an in-session note instead of spawning a
   * nested interactive host (which would recurse).
   */
  insideClaudeSession?: boolean;
  /**
   * Between-ideas continuation prompt (for tests). Returns true to launch another
   * fresh engineer session, false to stop the outer loop. Default: a TTY y/n prompt
   * that returns false when stdin is not a TTY (so non-interactive runs don't loop).
   */
  confirmAnother?: () => boolean | Promise<boolean>;
  /** Composer run boundary choice after a host leaves a touched run. */
  chooseComposerBoundary?: (input: {
    slug: string;
    step: string;
    provider: BuiltInProviderId;
    choices: readonly BoundaryChoice[];
    providers: readonly BuiltInProviderId[];
  }) =>
    | { choice: BoundaryChoice; switchTo?: BuiltInProviderId }
    | Promise<{ choice: BoundaryChoice; switchTo?: BuiltInProviderId }>;
  /** Test seam for PATH installation checks; production resolves the executable without probing a version. */
  providerInstalled?: (executable: string) => Promise<boolean>;
}

/** Render computed dependency evidence for the operator before the final JSON handoff. */
function renderLandDependencyDecision(
  dependency: NonNullable<LandSpecResult['dependency']>,
  print: (line: string) => void,
): void {
  if (dependency.proposals.kind !== 'computed') return;

  for (const proposal of dependency.proposals.proposals) {
    print(`engineer land: dependency proposal ${proposal.target} (${proposal.source})`);
  }
  for (const target of dependency.proposals.satisfied) {
    print(`engineer land: dependency satisfied ${target}`);
  }
  for (const advisory of dependency.proposals.advisory) {
    if (advisory.reason === 'markerless-branch' && advisory.branch) {
      print(`engineer land: dependency advisory markerless branch ${advisory.branch}`);
      continue;
    }
    if (advisory.reason === 'local-git' && advisory.message) {
      print(`engineer land: dependency advisory local-git ${advisory.message}`);
      continue;
    }
    const subject = advisory.target ?? advisory.branch;
    print(`engineer land: dependency advisory ${advisory.reason}${subject ? ` ${subject}` : ''}`);
  }
}

function forgetAuthorizationRefusalExplanation(error: unknown, attached: boolean): string {
  if (!(error instanceof GithubTrackerOperationRefusalError) || error.reason !== 'explicit-authorization-required')
    return '';

  return attached
    ? ' The operator declined the interactive approval.'
    : " The machine owner is not confirmed as this issue's sole assignee, and approval requires that you rerun the same command from an interactive terminal.";
}

/**
 * Spawn an interactive host with the operator's terminal attached.
 */
function spawnInteractiveHost(
  executable: string,
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, argv, { stdio: 'inherit', cwd, env });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 0));
  });
}

function dependencyRepository(project: { name: string; remote?: string }): string {
  const match = project.remote?.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
  return match?.[1] ?? project.name;
}

async function composerSourceRef(worktree: string, slug: string): Promise<string | undefined> {
  const staged = await readStagedIntakeOutcomes(worktree);
  if (staged.sourceRef) return staged.sourceRef;
  try {
    const marker = await readFile(join(worktree, '.docs', 'intake', `${slug}.md`), 'utf8');
    return /^Source-Ref:\s*(.+)$/m.exec(marker)?.[1]?.trim();
  } catch {
    return undefined;
  }
}

async function composerCommittedMarkerOwner(
  git: GitRunner,
  worktree: string,
  branch: string,
  slug: string,
): Promise<string | undefined> {
  try {
    const marker = await git(['show', `${branch}:.docs/intake/${slug}.md`], { cwd: worktree });
    if ((marker.exitCode ?? 0) !== 0) return undefined;
    return /^Owner:\s*(.+)$/m.exec(marker.stdout)?.[1]?.trim();
  } catch {
    return undefined;
  }
}

/**
 * Publication follows the committed remote owner whenever one exists.  A
 * take-over commit can be present locally after its guarded push was refused;
 * that local marker must not unlock ordinary checkpoint publication.
 */
export function checkpointPublicationOwner(input: {
  localMarkerOwner?: string;
  remoteMarkerOwner?: string;
}): string | undefined {
  return input.remoteMarkerOwner ?? input.localMarkerOwner;
}

function formatDependencyDrift(result: DependencyDriftResult): string {
  if (result.kind === 'repository-indeterminate') {
    return `Dependency drift audit: indeterminate (${result.cause})`;
  }
  const findings = <T,>(name: string, values: readonly T[], render: (value: T) => string): string =>
    values.length === 0
      ? `${name}: 0 findings`
      : `${name}: ${values.length} finding(s)\n${values.map((value) => `  ${render(value)}`).join('\n')}`;
  return [
    findings('unlinked', result.unlinked, (finding) => `${finding.source} → ${finding.target}`),
    findings('stale', result.stale, (finding) => `${finding.source} → ${finding.target}`),
    findings('cycles', result.cycles, (finding) => `{${finding.members.join(', ')}}`),
    findings('contradictions', result.contradictions, (finding) => `${finding.source} → ${finding.target}`),
    result.indeterminate.length === 0
      ? 'indeterminate: 0 findings'
      : `indeterminate: ${result.indeterminate.length} finding(s)\n${result.indeterminate.map((ref) => `  ${ref}`).join('\n')}`,
  ].join('\n');
}

async function loadLaunchConfig(launchingDirectory: string): Promise<ConfigResult> {
  const result = await loadMergedConfig(launchingDirectory);
  if (result.ok || result.error.type !== 'missing') return result;

  const userResult = await readUserConfig();
  if (userResult.parseError) {
    return {
      ok: false,
      error: { type: 'parse_error', message: `user config parse error: ${userResult.parseError}` },
    };
  }
  return validateConfig(userResult.config, launchingDirectory, { source: 'merged' });
}

/**
 * Default between-ideas prompt: after one engineer session exits, ask whether to
 * launch another in a FRESH session (clean context). Empty/`y`/`yes` → continue
 * (default), anything else → stop. Non-TTY stdin → false (don't loop unattended).
 *
 * Deliberately uses a one-shot raw `process.stdin` read rather than the line-reader
 * module. This is a single launcher continuation prompt between sessions, not a REPL
 * substrate; the orphaned-primitive guard bans that module in the engineer path
 * precisely to keep the old routing/authoring REPL from creeping back — which this
 * is not.
 */
function promptAnother(): Promise<boolean> {
  if (!process.stdin.isTTY) return Promise.resolve(false);
  process.stdout.write('\nProcess another idea in a fresh session? [Y/n] ');
  return new Promise((resolve) => {
    const onData = (chunk: Buffer): void => {
      process.stdin.off('data', onData);
      process.stdin.pause();
      const a = chunk.toString().trim().toLowerCase();
      resolve(a === '' || a === 'y' || a === 'yes');
    };
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

/** One terminal decision at a durable Composer boundary; non-TTY keeps handoff safe. */
function promptComposerBoundary(input: {
  providers: readonly BuiltInProviderId[];
}): Promise<{ choice: BoundaryChoice; switchTo?: BuiltInProviderId }> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve({ choice: 'handoff' });
  process.stdout.write(`Choose continue, switch <${input.providers.join('|')}>, or handoff: `);
  return new Promise((resolve) => {
    const onData = (chunk: Buffer): void => {
      process.stdin.off('data', onData);
      process.stdin.pause();
      const [choice, target] = chunk.toString().trim().toLowerCase().split(/\s+/, 2);
      if (choice === 'switch')
        resolve({ choice: 'switch', ...(target ? { switchTo: target as BuiltInProviderId } : {}) });
      else if (choice === 'handoff' || choice === 'hand-off') resolve({ choice: 'handoff' });
      else resolve({ choice: 'continue' });
    };
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

function promptComposerTakeover(previousOwner: string, branch: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(false);
  process.stdout.write(`Run ${branch} is owned by ${previousOwner}. Take over publishing? [y/N] `);
  return new Promise((resolve) => {
    const onData = (chunk: Buffer): void => {
      process.stdin.off('data', onData);
      process.stdin.pause();
      resolve(['y', 'yes'].includes(chunk.toString().trim().toLowerCase()));
    };
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

export function renderComposerLocalStatePrompt(input: {
  dirtyDocs: readonly string[];
  unpushedCommits: readonly string[];
  remote?: { step: string; lastActor?: string; lastAt?: string; tip: string };
}): string {
  const local = [...input.dirtyDocs, ...input.unpushedCommits].join(', ');
  const remote = input.remote
    ? ` Saved remote progress: step ${input.remote.step}; last actor ${input.remote.lastActor ?? 'unknown'}${input.remote.lastAt ? ` at ${input.remote.lastAt}` : ''}; origin/spec tip ${input.remote.tip}.`
    : '';
  return `Local Composer work (${local}).${remote} Keep local or discard to backup? [keep/discard] `;
}

function promptComposerLocalState(input: {
  dirtyDocs: readonly string[];
  unpushedCommits: readonly string[];
  remote?: { step: string; lastActor?: string; lastAt?: string; tip: string };
}): Promise<'keep-local' | 'discard-local' | undefined> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(undefined);
  process.stdout.write(renderComposerLocalStatePrompt(input));
  return new Promise((resolve) => {
    const onData = (chunk: Buffer): void => {
      process.stdin.off('data', onData);
      process.stdin.pause();
      resolve(chunk.toString().trim().toLowerCase().startsWith('discard') ? 'discard-local' : 'keep-local');
    };
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

/** Read the same-schema CLI producer ledger and find only this launcher run. */
async function findComposerLaunchRun(
  projects: readonly { name: string; path: string }[],
  launchId: string,
): Promise<{ project: { name: string; path: string }; slug: string; worktreePath: string } | undefined> {
  for (const project of projects) {
    let text: string;
    try {
      text = await readFile(join(project.path, '.pipeline', 'composer-events.jsonl'), 'utf8');
    } catch {
      continue;
    }
    const events = text.split('\n').flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as Record<string, unknown>] : [];
      } catch {
        return [];
      }
    });
    const started = [...events]
      .reverse()
      .find(
        (event) =>
          (event.type === 'composer_run_started' || event.type === 'composer_run_resumed') &&
          event.launchId === launchId &&
          typeof event.slug === 'string' &&
          typeof event.worktreePath === 'string',
      );
    if (started)
      return {
        project,
        slug: started.slug as string,
        worktreePath: started.worktreePath as string,
      };
  }
  return undefined;
}

async function executableOnPath(executable: string): Promise<boolean> {
  // `which` is an installation lookup, not a provider/version probe. It runs
  // before attaching a worktree or emitting a resume event.
  const result = await execa('which', [executable], { reject: false });
  return result.exitCode === 0;
}

/** Parse owner/repo from a remote URL (SSH or HTTPS). */
function parseGhRepo(remote: string): string | null {
  if (!remote) return null;
  // Matches both git@github.com:owner/repo.git and https://github.com/owner/repo.git
  const m = remote.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
  return m ? m[1] : null;
}

function featureMarkerForSpecBranch(branch: string): string {
  return `.docs/intake/${featureSlugForSpecBranch(branch)}.md`;
}

function featureSlugForSpecBranch(branch: string): string {
  const prefix = 'spec/';
  const slug = branch.startsWith(prefix) ? branch.slice(prefix.length) : '';
  if (!isSpecSlug(slug)) throw new Error(`engineer handoff: branch "${branch}" is not a canonical spec/<slug> branch.`);
  return slug;
}

/**
 * Build the one-use initial-publication composition.  Provenance intentionally
 * reads the committed spec branch (D2), never a live marker or PR hint; a
 * missing marker is a refusal before either remote mutation runs.
 */
export function initialSpecPublication(
  target: { remote?: string },
  branch: string,
  cwd: string,
  gh: NonNullable<DispatchEngineerOpts['gh']>,
  git: GitRunner,
  events?: GithubOperationEventEmitter,
): NonNullable<HandoffDeps['publication']> {
  const repository = target.remote ? parseGhRepo(target.remote)?.toLowerCase() : null;
  if (!repository || !/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new Error('engineer handoff: remote GitHub repository could not be resolved for guarded publication.');
  }
  const featureMarker = featureMarkerForSpecBranch(branch);
  const slug = featureSlugForSpecBranch(branch);
  const mutation = {
    provenance: {
      repository,
      // `readMutationProvenance` selects `specBranch` for publication=initial;
      // this required field is deliberately not used to infer or read main.
      defaultBranch: branch,
      specBranch: branch,
      featureMarker,
      publication: 'initial' as const,
      target: { repository, kind: 'remote-ref' as const, ref: `refs/heads/${branch}` },
    },
    dependencies: {
      resolveMachineOwner: async () => resolveDaemonOwner(await readMachineOwnerConfig(), gh, cwd),
      provenanceDiscovery: {
        readCommittedRecords: async ({ ref }: { readonly ref: string }) => {
          let paths: readonly string[];
          try {
            paths = (
              await resolveFeatureArtifact(gitRefManifestSource(cwd, ref), slug, 'intake', async () => [featureMarker])
            ).paths;
          } catch (error) {
            // A vanished or unavailable ref remains unreadable at the existing
            // injected Git seam. Preserve malformed manifests as fail-closed.
            if (error instanceof MalformedFeatureManifestError) throw error;
            paths = [featureMarker];
          }
          return Promise.all(
            paths.map(async (path) => {
              const { stdout } = await git(['show', `${ref}:${path}`], { cwd });
              // The mutation-provenance request keeps the stable legacy identity,
              // while this reader obtains its committed bytes from the manifest path.
              return { path: featureMarker, content: stdout };
            }),
          );
        },
      },
    },
  };
  return {
    repository,
    remote: {
      cwd,
      config: async (args) => git(args, { cwd }),
      runRemoteGit: git,
      mutation,
      events,
    },
    // The branch provenance authorizes the push only. PR creation is an
    // independently bound repository target; later presentation rebinds the
    // created PR identity rather than reusing this repository context.
    operations: createGuardedGithubOperationRunner(gh, {
      cwd,
      events,
      mutation: {
        ...mutation,
        provenance: { ...mutation.provenance, target: { repository, kind: 'repository' } },
      },
    }),
    // Post-create Refs/release-metadata/label writes rebind to the created PR
    // (#2703); the repository binding above authorizes creation only.
    presentation: (prUrl: string) => {
      const bound = bindMutationToPullRequest(mutation, prUrl);
      return bound ? createGuardedGithubOperationRunner(gh, { cwd, mutation: bound, events }) : undefined;
    },
  };
}

/**
 * Compose the checkpoint's guarded transport at the production boundary.  The
 * checkpoint module deliberately knows only its retryable publication seam;
 * this is where that seam is bound to the same guarded remote/GitHub paths as
 * handoff.  In particular, a clean retry reaches this adapter too.
 */
export function checkpointPublication(
  target: { remote?: string; canonicalPath: string },
  branch: string,
  worktree: string,
  gh: NonNullable<DispatchEngineerOpts['gh']>,
  git: GitRunner,
  events: ConductorEventEmitter,
  onPublished: (input: { slug: string; branch: string; prUrl: string }) => Promise<void>,
): NonNullable<CheckpointDeps['publication']> {
  const guarded = initialSpecPublication(target, branch, worktree, gh, git, events);
  const repository = guarded.repository;
  const prNumber = (url: string): number => {
    const match = /\/pull\/(\d+)$/.exec(url);
    if (!match) throw new Error(`compose checkpoint: invalid draft PR URL ${url}`);
    return Number(match[1]);
  };
  return {
    // A repository is free to call its default branch anything. Keep this on
    // the existing repository-bound read path rather than smuggling a guessed
    // base into the publication primitive.
    resolveDefaultBase: async () => {
      const stdout = await runTrackerRepositoryRead(
        gh,
        worktree,
        'repository.read',
        repository,
        { kind: 'repository' },
        ['repo', 'view', repository, '--json', 'defaultBranchRef'],
      );
      const parsed = JSON.parse(stdout || '{}') as { defaultBranchRef?: { name?: unknown } };
      if (typeof parsed.defaultBranchRef?.name !== 'string' || parsed.defaultBranchRef.name.length === 0) {
        throw new Error(`compose checkpoint: could not resolve the default branch for ${repository}`);
      }
      return parsed.defaultBranchRef.name;
    },
    push: async (requestedBranch) => {
      const result = await executeRemoteGit(
        ['push', '-u', 'origin', `HEAD:refs/heads/${requestedBranch}`],
        guarded.remote,
      );
      if (result.kind === 'executed') return;
      if (result.kind === 'failed') throw new Error(result.error);
      if (result.kind === 'refused') throw new Error(`guarded push refused: ${result.reason}`);
      throw new Error('guarded push did not identify a remote write');
    },
    findOpenPullRequest: async (requestedBranch) => {
      try {
        const stdout = await runTrackerRepositoryRead(
          gh,
          worktree,
          'pull-request.read',
          repository,
          { kind: 'repository' },
          ['pr', 'view', requestedBranch, '--repo', repository, '--json', 'url,body'],
        );
        const parsed = JSON.parse(stdout || '{}') as { url?: unknown; body?: unknown };
        return typeof parsed.url === 'string'
          ? { url: parsed.url, body: typeof parsed.body === 'string' ? parsed.body : '' }
          : undefined;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/no pull requests? found|could not resolve to a pull request|not found/i.test(message)) return undefined;
        throw error;
      }
    },
    createDraftPullRequest: async (input) => {
      const result = await executeGithubOperation(
        {
          operation: 'pull-request.create',
          repository,
          resource: { kind: 'repository' },
          context: { actor: 'composer-checkpoint' },
          payload: { title: input.title, body: input.body, head: input.branch, base: input.base, draft: true },
        },
        guarded.operations,
      );
      if (result.kind === 'executed') {
        const url =
          result.url ??
          (result.target.kind === 'pull-request'
            ? `https://github.com/${result.target.repository}/pull/${result.target.number}`
            : undefined);
        if (url) return { url, body: input.body };
      }
      if (result.kind === 'refused') throw new Error(`guarded draft PR creation refused: ${result.reason}`);
      throw new Error(
        result.kind === 'failed' ? result.error : 'guarded draft PR creation did not identify a pull request',
      );
    },
    editPullRequest: async ({ url, body }) => {
      const result = await executeGithubOperation(
        {
          operation: 'pull-request.edit',
          repository,
          resource: { kind: 'pull-request', number: prNumber(url) },
          context: { actor: 'composer-checkpoint' },
          payload: { body },
        },
        guarded.presentation?.(url) ?? guarded.operations,
      );
      if (result.kind !== 'executed')
        throw new Error(result.kind === 'failed' ? result.error : 'guarded PR refresh was refused');
    },
    published: onPublished,
  };
}

/** Rebuild the durable intake entry when a checkpoint or resume crosses a process boundary. */
async function recordDecidingIntakeLedger(
  engineerDir: string | undefined,
  input: { sourceRef?: string; branch: string; draftPrUrl?: string },
): Promise<void> {
  if (!input.sourceRef) return;
  const ledger = createLedger(join(engineerDir ?? resolveEngineerDir({}), 'ledger.json'));
  const existing = await ledger.get(GITHUB_ISSUES_SOURCE, input.sourceRef);
  if (!existing) await ledger.record({ source: GITHUB_ISSUES_SOURCE, sourceRef: input.sourceRef });
  await ledger.transition(GITHUB_ISSUES_SOURCE, input.sourceRef, 'deciding', {
    branch: input.branch,
    ...(input.draftPrUrl ? { draftPrUrl: input.draftPrUrl } : {}),
  });
}

/** Bind every local checkpoint caller to one ownership, publication, and ledger policy. */
async function prepareCheckpointDeps(input: {
  target: Parameters<typeof checkpointPublication>[0];
  branch: string;
  worktree: string;
  gh: NonNullable<DispatchEngineerOpts['gh']>;
  git: GitRunner;
  events: ConductorEventEmitter;
  provider?: string;
  engineerDir?: string;
  sourceRef?: string;
  step?: string;
  resolveOwner?: () => Promise<OwnerResolution>;
}): Promise<CheckpointDeps> {
  const slug = input.branch.replace(/^spec\//, '');
  const sourceRef = input.sourceRef ?? (await composerSourceRef(input.worktree, slug));
  // The remote branch is the publication authority.  A failed take-over push
  // leaves B's marker in the local commit, but origin still says A owns the
  // run; retain local-only mode until that committed remote marker changes.
  const localMarkerOwner = await composerCommittedMarkerOwner(input.git, input.worktree, input.branch, slug);
  const remoteMarkerOwner = input.target.remote
    ? await composerCommittedMarkerOwner(input.git, input.worktree, `origin/${input.branch}`, slug)
    : undefined;
  const markerOwner = checkpointPublicationOwner({ localMarkerOwner, remoteMarkerOwner });
  const owner = await (
    input.resolveOwner ?? (async () => resolveDaemonOwner(await readMachineOwnerConfig(), input.gh, input.worktree))
  )();
  const localOnly = Boolean(markerOwner && (!owner.resolved || markerOwner !== owner.id));
  return {
    git: async (args) => {
      const result = await input.git([...args], { cwd: input.worktree });
      return { exitCode: result.exitCode ?? 0, stdout: result.stdout, stderr: '' };
    },
    resolveOwner: async () => owner,
    emit: async (event) => input.events.emitOrThrow(event),
    provider: input.provider,
    sourceRef,
    localOnly,
    localOnlyOwner: markerOwner,
    changeSet: async () => {
      try {
        return [...(await resolveIdeaFiles(input.worktree, input.target.canonicalPath))];
      } catch {
        throw new Error(
          `compose checkpoint: cannot accept ${input.step ?? 'this step'} because branch changes are unavailable; ` +
            'no approval was recorded for the current branch changes. Restore the branch and retry compose checkpoint.',
        );
      }
    },
    publication:
      input.target.remote && input.branch.startsWith('spec/')
        ? checkpointPublication(
            input.target,
            input.branch,
            input.worktree,
            input.gh,
            input.git,
            input.events,
            async ({ branch, prUrl }) =>
              recordDecidingIntakeLedger(input.engineerDir, { sourceRef, branch, draftPrUrl: prUrl }),
          )
        : undefined,
  };
}

/**
 * A host process is an authoring boundary: reload its durable record after it
 * exits, then checkpoint the current first-unaccepted step with the provider
 * that actually ran that host. Callers present the refreshed summary at their
 * own boundary (interactive relaunch or direct-resume return).
 */
async function handleComposerHostExit(input: {
  target: Parameters<typeof checkpointPublication>[0];
  branch: string;
  worktree: string;
  slug: string;
  gh: NonNullable<DispatchEngineerOpts['gh']>;
  git: GitRunner;
  events: ConductorEventEmitter;
  provider: BuiltInProviderId;
  engineerDir?: string;
  resolveOwner?: () => Promise<OwnerResolution>;
  checkpoint?: DispatchEngineerOpts['checkpoint'];
  printErr: (message: string) => void;
  /** A prior unsuccessful publication remains unsafe until a retry succeeds. */
  priorSaveFailed?: boolean;
}): Promise<{
  record?: ReturnType<typeof parseRunRecord>;
  summary?: ReturnType<typeof summarizeRun>;
  saved?: Awaited<ReturnType<typeof checkpointComposerRun>>;
  saveFailed: boolean;
}> {
  const recordPath = join(input.worktree, '.docs', 'composer-runs', `${input.slug}.json`);
  let record: ReturnType<typeof parseRunRecord> | undefined;
  try {
    record = parseRunRecord(await readFile(recordPath, 'utf8'));
  } catch {
    record = undefined;
  }
  const status = await input.git(['status', '--porcelain', '--untracked-files=all', '--', '.docs'], {
    cwd: input.worktree,
  });
  const dirtyDocs = (status.exitCode ?? 0) === 0 && status.stdout.trim().length > 0;
  let saved: Awaited<ReturnType<typeof checkpointComposerRun>> | undefined;
  let saveFailed = input.priorSaveFailed ?? false;
  const preExitSummary = record ? summarizeRun(record) : undefined;

  // A session can exit during its first DECIDE step, before a run record exists.
  // Dirty artifacts still need the initial durable draft checkpoint.
  if (
    (record || dirtyDocs) &&
    (!preExitSummary || preExitSummary.nextStep !== 'delivery') &&
    (dirtyDocs || saveFailed)
  ) {
    const step = preExitSummary?.nextStep ?? 'explore';
    try {
      saved = input.checkpoint
        ? await input.checkpoint({ worktree: input.worktree, step, state: 'draft', provider: input.provider })
        : await (async () => {
            const deps = await prepareCheckpointDeps({
              target: input.target,
              branch: input.branch,
              worktree: input.worktree,
              gh: input.gh,
              git: input.git,
              events: input.events,
              provider: input.provider,
              engineerDir: input.engineerDir,
              resolveOwner: input.resolveOwner,
            });
            return checkpointComposerRun({ worktree: input.worktree, step, state: 'draft' }, deps);
          })();
      saveFailed = saved.published === false && Boolean(input.target.remote);
    } catch (error) {
      // The local commit is deliberately durable before publication. Continue
      // to the boundary so the operator can retry or hand off.
      input.printErr(formatComposerCheckpointHostExitFailure(error));
      saveFailed = true;
    }
  }

  try {
    record = parseRunRecord(await readFile(recordPath, 'utf8'));
  } catch {
    record = undefined;
  }
  const summary = record && summarizeRun(record).nextStep !== 'delivery' ? summarizeRun(record) : undefined;
  return { record, ...(summary ? { summary } : {}), ...(saved ? { saved } : {}), saveFailed };
}

/** Render the interactive compose/resume checkpoint result after a host exits. */
export function formatComposerCheckpointHostExitFailure(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  // A publication error proves the branch push completed. Only failures before
  // that confirmation may be described as local-only.
  return error instanceof CheckpointPublicationError
    ? `compose: ${detail}`
    : `compose: draft is saved locally only. ${detail}`;
}

/** Run the deterministic checkpoint primitive without leaving its dispatch policy inline. */
async function runCheckpointCommand(input: {
  dispatch: Extract<EngineerDispatchDescriptor, { kind: 'checkpoint' }>;
  opts: DispatchEngineerOpts;
  registryPath?: string;
  engineerDir?: string;
  gh: GhRunner;
  git: GitRunner;
  print: (message: string) => void;
  printErr: (message: string) => void;
}): Promise<number> {
  const { worktree, step, state, notesFile } = input.dispatch;
  try {
    const result = input.opts.checkpoint
      ? await input.opts.checkpoint({ worktree, step, state, ...(notesFile ? { notesFile } : {}) })
      : await runLocalCheckpoint({ ...input, worktree, step, state, notesFile });
    if (!result.committed) input.print('compose checkpoint: no new local changes to publish.');
    input.print(JSON.stringify({ kind: 'checkpoint', ...result }));
    return 0;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    // CheckpointPublicationError is the typed proof that the branch push
    // completed. Every other failure happened before that durable remote save.
    const savedNothingRemotely = !(error instanceof CheckpointPublicationError);
    input.printErr(
      `engineer checkpoint: ${savedNothingRemotely ? 'This attempt saved nothing remotely. ' : ''}${detail}`,
    );
    return 1;
  }
}

/** Save a checkpoint through the production registry, event, and publication boundaries. */
async function runLocalCheckpoint(
  input: Omit<Parameters<typeof runCheckpointCommand>[0], 'dispatch'> & {
    worktree: string;
    step: string;
    state: 'accepted' | 'draft';
    notesFile?: string;
  },
): Promise<Awaited<ReturnType<typeof checkpointComposerRun>>> {
  const reader = createRegistryReader(input.registryPath ? { registryPath: input.registryPath } : {});
  const projects = await reader.listProjects();
  const project = projects.find(
    (candidate) => input.worktree === candidate.path || input.worktree.startsWith(`${candidate.path}/.worktrees/`),
  );
  if (!project)
    throw new Error(
      `compose checkpoint: worktree "${input.worktree}" is not beneath a registered project; register the repository first with conduct register.`,
    );
  const target = await resolveTargetRepo(project.path, reader);
  const events = new ConductorEventEmitter();
  const persister = new EventPersister(join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'), events);
  persister.start();
  try {
    const branchResult = await input.git(['branch', '--show-current'], { cwd: input.worktree });
    const deps = await prepareCheckpointDeps({
      target,
      branch: branchResult.stdout.trim(),
      worktree: input.worktree,
      gh: input.gh,
      git: input.git,
      events,
      provider: (input.opts.env ?? process.env).AI_CONDUCTOR_AUTHORING_PROVIDER,
      engineerDir: input.engineerDir,
      step: input.step,
      resolveOwner: input.opts.resolveCheckpointOwner,
    });
    // Keep the persister subscribed until checkpointComposerRun has emitted its
    // terminal event. Returning the promise directly would run finally first.
    return await checkpointComposerRun(
      {
        worktree: input.worktree,
        step: input.step,
        state: input.state,
        ...(input.notesFile ? { notesFile: input.notesFile } : {}),
      },
      deps,
    );
  } finally {
    persister.stop();
  }
}

function isComposerBoundaryInteractive(opts: DispatchEngineerOpts): boolean {
  return (opts.isAttachedTerminal ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY)))();
}

/** A test may provide its own chooser; the real prompt needs real terminal input to re-offer. */
function canRepeatComposerBoundary(opts: DispatchEngineerOpts): boolean {
  return (
    isComposerBoundaryInteractive(opts) &&
    (opts.chooseComposerBoundary !== undefined || Boolean(process.stdin.isTTY && process.stdout.isTTY))
  );
}

/** Prompt and validate one launcher boundary choice; undefined re-offers only on a TTY. */
async function chooseComposerBoundaryAction(input: {
  opts: DispatchEngineerOpts;
  slug: string;
  step: string;
  activeProvider: BuiltInProviderId;
  hasRemote: boolean;
  printErr: (message: string) => void;
}): Promise<ReturnType<typeof resolveBoundaryProvider> | undefined> {
  const providers = BUILT_IN_PROVIDERS.filter((provider) =>
    supportsProviderCapability(provider, 'interactiveLaunch'),
  ).map((provider) => provider.id);
  const boundary = input.opts.chooseComposerBoundary
    ? await input.opts.chooseComposerBoundary({
        slug: input.slug,
        step: input.step,
        provider: input.activeProvider,
        choices: ['continue', 'switch', 'handoff'],
        providers,
      })
    : await promptComposerBoundary({ providers });
  try {
    return resolveBoundaryProvider({
      choice: boundary.choice,
      activeProvider: input.activeProvider,
      switchTo: boundary.switchTo,
      hasRemote: input.hasRemote,
    });
  } catch (error) {
    input.printErr(`compose boundary: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** Emit the terminal hand-off only after a published checkpoint is available. */
async function handoffComposerBoundary(input: {
  target: Parameters<typeof checkpointPublication>[0];
  branch: string;
  slug: string;
  worktree: string;
  saved?: Awaited<ReturnType<typeof checkpointComposerRun>>;
  gh: GhRunner;
  events: ConductorEventEmitter;
  print: (message: string) => void;
}): Promise<void> {
  const owner = await resolveDaemonOwner(await readMachineOwnerConfig(), input.gh, input.worktree);
  const repository = input.target.remote ? parseGhRepo(input.target.remote) : undefined;
  const existing = repository
    ? await findExistingSpecPullRequest(
        async (args, options) => {
          const result = await input.gh(args, { ...options, cwd: options?.cwd ?? input.worktree });
          return { ...result, stderr: '' };
        },
        repository,
        input.branch,
        input.worktree,
      )
    : undefined;
  const prUrl = input.saved?.prUrl ?? existing?.url;
  await input.events.emitOrThrow({
    type: 'composer_run_handed_off',
    slug: input.slug,
    actor: owner.resolved ? owner.id : 'unresolved',
    ...(prUrl ? { prUrl } : {}),
  });
  input.print(`Composer run handed off${prUrl ? `: ${prUrl}` : ''}. Resume with compose resume ${input.branch}.`);
}

/** Resolve a resume selector to exactly one registered Composer project. */
async function resolveComposerResumeTarget(input: {
  dispatch: Extract<EngineerDispatchDescriptor, { kind: 'resume' }>;
  registryPath?: string;
}): Promise<{
  target: Awaited<ReturnType<typeof resolveTargetRepo>>;
  repository: string;
  selector: ResumeTarget;
}> {
  const reader = createRegistryReader(input.registryPath ? { registryPath: input.registryPath } : {});
  const projects = await reader.listProjects();
  const selector = parseResumeTarget(input.dispatch.target);
  const selectorRepository = selector.kind === 'intake' || selector.kind === 'pr' ? selector.repository : undefined;
  const project = input.dispatch.project
    ? projects.find((item) => item.name === input.dispatch.project)
    : selectorRepository
      ? projects.find((item) => dependencyRepository(item).toLowerCase() === selectorRepository.toLowerCase())
      : projects.length === 1
        ? projects[0]
        : undefined;
  if (!project)
    throw new Error(
      input.dispatch.project
        ? `project "${input.dispatch.project}" is not registered; register it with conduct register <path> before resuming.`
        : selectorRepository
          ? `compose resume: repository ${selectorRepository} is not registered; register it with conduct register <path>.`
          : projects.length === 0
            ? 'compose resume: no registered projects; register it with conduct register <path>.'
            : 'compose resume: target has no repository qualifier; searched registered projects and require --project.',
    );
  const repository = dependencyRepository(project);
  if (selectorRepository && repository.toLowerCase() !== selectorRepository.toLowerCase())
    throw new Error(
      `compose resume: repository ${selectorRepository} is not registered for this target; register it with conduct register <path>.`,
    );
  return { target: await resolveTargetRepo(project.path, reader), repository, selector };
}

/** Reconcile an abandoned local resume worktree before it is attached again. */
function reconcileComposerResumeLocalState(input: {
  target: Awaited<ReturnType<typeof resolveTargetRepo>>;
  opts: DispatchEngineerOpts;
  git: GitRunner;
}) {
  return async (branch: string) => {
    const slug = branch.slice('spec/'.length);
    const path = join(input.target.canonicalPath, '.worktrees', `engineer-${slug}`);
    const hasWorktree = await access(path).then(
      () => true,
      () => false,
    );
    const localRef = hasWorktree ? 'HEAD' : branch;
    // A fresh machine has only origin/spec/<slug>.  Do not ask the production
    // Git runner to compare a local ref which has not been created yet:
    // ensureWorktree will attach its tracking branch after this reconciliation.
    const localRefExists = hasWorktree
      ? true
      : (
          await input
            .git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], {
              cwd: input.target.canonicalPath,
            })
            .catch(() => ({ exitCode: 1, stdout: '' }))
        ).exitCode === 0;
    const status = hasWorktree
      ? await input.git(['status', '--porcelain', '--untracked-files=all'], { cwd: path })
      : { stdout: '' };
    const dirtyDocs = status.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(3));
    const ahead =
      input.target.remote && localRefExists
        ? await input.git(['log', '--format=%h', `origin/${branch}..${localRef}`], {
            cwd: hasWorktree ? path : input.target.canonicalPath,
          })
        : { stdout: '' };
    const unpushedCommits = ahead.stdout.split('\n').filter(Boolean);
    const fastForwardable =
      !input.target.remote || !localRefExists
        ? true
        : await isComposerResumeFastForwardable({
            target: input.target,
            git: input.git,
            branch,
            localRef,
            cwd: hasWorktree ? path : input.target.canonicalPath,
          });
    if (!hasWorktree && input.target.remote && localRefExists && unpushedCommits.length === 0 && !fastForwardable) {
      await input.git(['branch', '-f', branch, `origin/${branch}`], { cwd: input.target.canonicalPath });
    }
    if (hasWorktree && input.target.remote && unpushedCommits.length === 0 && !dirtyDocs.length && !fastForwardable) {
      const merged = await input.git(['merge', '--ff-only', `origin/${branch}`], { cwd: path });
      if ((merged.exitCode ?? 0) !== 0)
        throw new Error(`compose resume: could not fast-forward clean worktree for ${branch}: ${merged.stdout}`);
    }
    const remote = input.target.remote
      ? await readComposerResumeRemoteState({ target: input.target, git: input.git, branch, slug })
      : undefined;
    const interactive = isComposerBoundaryInteractive(input.opts);
    const choice =
      dirtyDocs.length || unpushedCommits.length
        ? input.opts.chooseComposerLocalState
          ? await input.opts.chooseComposerLocalState({ dirtyDocs, unpushedCommits })
          : await promptComposerLocalState({ dirtyDocs, unpushedCommits, remote })
        : undefined;
    return {
      leftovers: { dirtyDocs, unpushedCommits },
      interactive,
      choice,
      fastForwardable,
      discard: async () => {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        if (dirtyDocs.length > 0 && hasWorktree) {
          await input.git(['add', '-A'], { cwd: path });
          await input.git(['commit', '-m', withDaemonCoAuthorTrailer(`composer WIP backup: ${slug}`)], { cwd: path });
        }
        const cwd = hasWorktree ? path : input.target.canonicalPath;
        await input.git(['branch', `composer-backup/${slug}-${stamp}`, localRef], { cwd });
        if (!input.target.remote) return;
        if (hasWorktree) {
          await input.git(['reset', '--hard', `origin/${branch}`], { cwd });
          return;
        }
        await input.git(['branch', '-f', branch, `origin/${branch}`], { cwd });
      },
    };
  };
}

async function isComposerResumeFastForwardable(input: {
  target: Awaited<ReturnType<typeof resolveTargetRepo>>;
  git: GitRunner;
  branch: string;
  localRef: string;
  cwd: string;
}): Promise<boolean> {
  const [base, remoteHead] = await Promise.all([
    input.git(['merge-base', `origin/${input.branch}`, input.localRef], { cwd: input.cwd }),
    input.git(['rev-parse', `origin/${input.branch}`], { cwd: input.cwd }),
  ]);
  return base.stdout.trim() === remoteHead.stdout.trim();
}

async function readComposerResumeRemoteState(input: {
  target: Awaited<ReturnType<typeof resolveTargetRepo>>;
  git: GitRunner;
  branch: string;
  slug: string;
}) {
  const tip = await input.git(['rev-parse', `origin/${input.branch}`], { cwd: input.target.canonicalPath });
  let serialized: Awaited<ReturnType<typeof input.git>>;
  try {
    serialized = await input.git(['show', `origin/${input.branch}:.docs/composer-runs/${input.slug}.json`], {
      cwd: input.target.canonicalPath,
    });
  } catch {
    // land-spec deliberately strips this record.  It is absent remote state,
    // not a failed resume; resume.ts will surface delivery after attachment.
    return undefined;
  }
  if ((serialized.exitCode ?? 0) !== 0) return undefined;
  try {
    const summary = summarizeRun(parseRunRecord(serialized.stdout));
    return { step: summary.nextStep, lastActor: summary.lastActor, lastAt: summary.lastAt, tip: tip.stdout.trim() };
  } catch {
    return { step: 'unknown', tip: tip.stdout.trim() };
  }
}

/** Attach the saved branch only after local reconciliation selected a safe state. */
function attachComposerResumeWorktree(input: {
  target: Awaited<ReturnType<typeof resolveTargetRepo>>;
  git: GitRunner;
  requestedTarget: string;
}) {
  return async (branch: string) => {
    const slug = branch.slice('spec/'.length);
    if (!input.target.remote) {
      const existing = await input.git(['show-ref', '--verify', `refs/heads/${branch}`], {
        cwd: input.target.canonicalPath,
      });
      if ((existing.exitCode ?? 0) !== 0)
        throw new Error(
          `compose resume: no saved Composer run found for ${input.requestedTarget} (searched existing local ${branch})`,
        );
    }
    const result = await ensureWorktree({
      root: input.target.canonicalPath,
      path: join(input.target.canonicalPath, '.worktrees', `engineer-${slug}`),
      branch,
      resolveBase: async () => 'HEAD',
    });
    return { worktree: result.path };
  };
}

/**
 * Per-subcommand `--help`/`-h` text (#524). Each entry states: what the subcommand
 * does, its flags (required vs optional), what durable state it mutates (or that
 * it is read-only), and where it sits in the idea→spec loop (claim → worktree →
 * land → handoff → resolve/forget; poll/migrate-issue-deps are out-of-band
 * maintenance ops).
 */
export const SUBCOMMAND_HELP = {
  projects:
    'compose projects — list the registered projects from the project registry.\n' +
    'Flags: none.\n' +
    'Mutates: nothing (read-only).\n' +
    'Loop fit: informational only — inspect which projects the engineer can route ideas to; not a step in the claim → worktree → land → handoff → resolve/forget loop.',
  'dep-audit':
    'compose dep-audit --project <name> — report unlinked, stale, cyclic, and contradictory issue dependencies.\n' +
    'Flags: --project <name> (required; must name a registered project).\n' +
    'Mutates: nothing (read-only tracker audit).\n' +
    'Loop fit: out-of-band maintenance report; it never creates, removes, or changes dependency links.',
  worktree:
    'compose worktree --project <name> --idea "<idea>" [--source-ref <ref>] [--body <text>] — create the per-idea worktree used to author a spec.\n' +
    'Flags: --project <name> (required), --idea "<text>" (required), --source-ref <ref> (optional — resolves the claim record for intake-sourced ideas), --body <text> (optional — stages the intake body).\n' +
    'Mutates: creates a git worktree and branch on disk for the project.\n' +
    'Loop fit: second step of the loop — claim → worktree → land → handoff → resolve/forget.',
  phase:
    'compose phase --worktree <path> --phase <phase> — label the current composer pane for an active DECIDE phase.\n' +
    'Flags: --worktree <path> (required), --phase <phase> (required).\n' +
    'Mutates: updates only the current herdr or tmux pane label when one is identified by the environment.\n' +
    'Loop fit: informational phase marker during DECIDE; it does not change authored artifacts or workflow state.',
  land:
    'compose land --project <name> --idea "<idea>" --worktree <path> [--source-ref <ref>] — commit the authored .docs/ set on the spec/<slug> branch inside the worktree.\n' +
    'Flags: --project <name> (required), --idea "<text>" (required), --worktree <path> (required — strict isolation, never falls back to the primary checkout), --source-ref <ref> (optional — intake write-back anchor for github-issues-sourced ideas).\n' +
    'Mutates: commits the authored .docs/ set on the spec/<slug> branch inside the worktree.\n' +
    'Loop fit: third step — claim → worktree → land → handoff → resolve/forget.',
  handoff:
    'compose handoff --project <name> --branch <branch> --worktree <path> [--source-ref <ref>] — push the spec branch, open the spec PR, and hand the landed spec off to the daemon/build phase.\n' +
    'Flags: --project <name> (required), --branch <branch> (required), --worktree <path> (required), --source-ref <ref> (optional — intake write-back anchor).\n' +
    'Mutates: pushes the spec branch; opens the spec PR or marks an existing draft spec PR ready for review; uses a local-commit fallback when no remote is configured; nudges the daemon and updates ledger write-back state when --source-ref is present.\n' +
    'Loop fit: fourth step — claim → worktree → land → handoff → resolve/forget.',
  checkpoint:
    'compose checkpoint --worktree <path> --step <step> (--accept | --draft) [--notes-file <file>] — save one DECIDE boundary and publish it when guarded publication is available.\n' +
    'Flags: --worktree, --step, and exactly one of --accept or --draft are required; --notes-file is optional.\n' +
    'Mutates: commits .docs artifacts, the composer run record, and owner marker; guarded publication pushes the checkpoint and creates or refreshes a draft PR.\n' +
    'Loop fit: durable per-step DECIDE checkpoint before publication.',
  resume:
    'compose resume <PR|spec/branch|owner/repo#issue> [--provider <id>] [--project <name>] — attach a saved Composer run.\n' +
    'Flags: a run selector is required; --provider and --project are optional.\n' +
    'Mutates: may fetch and attach the saved spec branch; it never accepts an unaccepted DECIDE step.\n' +
    'Loop fit: continue a draft DECIDE run from its first unaccepted step.',
  'plan-review':
    'compose plan-review --project <name> --worktree <path> [--max-prompt-chars <positive-integer>] [--accept <finding-id> --reason <text> | --acknowledge --reason <text>] — run or disposition the bounded source-grounded plan review.\n' +
    'Flags: --project <name> and --worktree <path> are required; --source-ref is optional.\n' +
    'Mutates: writes only .docs/plan-review/<plan-stem>.md and composer events.\n' +
    'Loop fit: DECIDE gate after coherence-check and before land.',
  poll:
    'compose poll — poll configured intake sources (e.g. github-issues) and enqueue new ideas into the durable inbox.\n' +
    'Flags: none.\n' +
    'Mutates: writes new envelopes to the file-backed inbox queue.\n' +
    'Loop fit: out-of-band maintenance op — primes the inbox but is not itself a step in claim → worktree → land → handoff → resolve/forget.',
  claim:
    'compose claim — atomically dequeue the oldest pending idea from the inbox for the operator to work.\n' +
    'Flags: none.\n' +
    'Mutates: dequeues from the inbox and records a claimed entry in the ledger.\n' +
    'Loop fit: first step of the loop — claim → worktree → land → handoff → resolve/forget.',
  forget:
    'compose forget <sourceRef> [--resolved-by <reference>] — drop a ledger entry and strip its intake label.\n' +
    'Flags: <sourceRef> positional (required, must not start with a dash), --resolved-by <reference> (optional — comments the reference on the originating GitHub issue, then closes it).\n' +
    'Mutates: removes the entry from the ledger and strips the source label (e.g. on the GitHub issue); --resolved-by comments and closes the originating issue and works without a ledger entry. Without --resolved-by the issue does not close.\n' +
    'Authorization: when the machine owner is not the sole assignee, each write asks for approval at an interactive terminal; non-interactive invocations are refused.\n' +
    'Loop fit: terminal step — claim → worktree → land → handoff → resolve/forget (abandon path, alternative to resolve).',
  resolve:
    'compose resolve <sourceRef> --pr-url <url> [--branch <branch>] — mark a claimed ledger entry as delivered when the normal write-back failed.\n' +
    'Flags: <sourceRef> positional (required), --pr-url <url> (required, must be http:// or https://), --branch <branch> (optional).\n' +
    'Mutates: stamps the ledger entry with prUrl (and branch, if given), recovering from a stranded claimed-but-undelivered state.\n' +
    'Loop fit: terminal step — claim → worktree → land → handoff → resolve/forget (recovery path, alternative to forget).',
  unclaim:
    'compose unclaim <sourceRef> — requeue a claimed ledger entry back to pending (single-idea recovery).\n' +
    'Flags: <sourceRef> positional (required, must not start with --).\n' +
    'Mutates: flips the ledger entry from claimed to pending, preserving capturedAt; refuses (acted:false) as a non-error on absent or non-claimed entries.\n' +
    'Loop fit: out-of-band maintenance op — recovers a stale/stranded claim so it can be re-claimed; not a step in claim → worktree → land → handoff → resolve/forget.',
  requeue:
    'compose requeue --stale [--older-than <dur>] — bulk-recover stranded claimed ledger entries (e.g. "24h", "2d").\n' +
    'Flags: --stale (required — invokes bulk recovery mode), --older-than <dur> (optional, overrides the resolved default stale-claim window).\n' +
    'Mutates: flips each eligible claimed entry to pending (preserving capturedAt), or forgets it (removes from ledger) when its originating GitHub issue is confirmed closed; never forgets on an unconfirmed/errored liveness read.\n' +
    'Loop fit: out-of-band maintenance op — bulk recovery of the whole stranded class; not a step in claim → worktree → land → handoff → resolve/forget.',
  'migrate-issue-deps':
    'compose migrate-issue-deps [--confirm] — one-time migration of prose-based issue dependency references to structured links.\n' +
    'Flags: --confirm (optional — without it, dry-run only: proposes changes with zero writes; with it, applies via the GET-before-POST writer).\n' +
    'Mutates: nothing by default (dry-run); with --confirm, updates issue bodies/links on the source tracker.\n' +
    'Loop fit: out-of-band maintenance op, not a step in claim → worktree → land → handoff → resolve/forget.',
} satisfies Record<(typeof ENGINEER_SUBCOMMANDS)[number], string>;

/** Print the canonical compose usage/guide text (front door + deterministic primitives). */
function printGuide(print: (s: string) => void): void {
  // ai-conductor:session-command-context=operator-only
  print(
    'Compose is the agent-hosted idea→spec loop. Run `ai-conductor compose` (no\n' +
      'subcommand) to drop into an interactive host /composer session and drive it\n' +
      'with a human in the loop. `conduct-ts engineer` remains a deprecated alias. The\n' +
      'subcommands below are the deterministic primitives\n' +
      'the /composer skill calls in-chat:\n' +
      '\n' +
      '  ai-conductor compose                                     — launch the interactive /composer loop (pre-polls intake)\n' +
      '  ai-conductor compose --idea "<text>"                     — launch driving a specific idea (skips intake poll)\n' +
      '  ai-conductor compose [--provider <id>] [--idea "<text>"] — launch with an optional provider and/or specific idea\n' +
      '  ai-conductor compose projects                            — list registered projects\n' +
      '  ai-conductor compose dep-audit --project <name>         — read-only dependency drift report\n' +
      '  ai-conductor compose claim                               — dequeue the oldest pending intake idea (JSON)\n' +
      '  ai-conductor compose worktree --project <n> --idea "<i>" [--source-ref <ref>]  — create the per-idea authoring worktree\n' +
      '  ai-conductor compose plan-review --project <n> --worktree <p> [--max-prompt-chars <positive-integer>] [--accept <id> --reason <text> | --acknowledge --reason <text>] — run or disposition bounded plan review\n' +
      '  ai-conductor compose land --project <n> --idea "<i>" --worktree <p> [--source-ref <ref>]    — commit spec artifacts in the worktree\n' +
      '  ai-conductor compose handoff --project <n> --branch <b> --worktree <p> [--source-ref <ref>] — open spec PR + remove worktree + nudge daemon\n' +
      '  ai-conductor compose checkpoint --worktree <p> --step <step> (--accept | --draft) [--notes-file <f>] — locally save a DECIDE checkpoint\n' +
      '  ai-conductor compose resolve <ref> --pr-url <url> [--branch <b>]              — mark a claimed entry as delivered (recovery from write-back failure)\n' +
      '  ai-conductor compose unclaim <owner/repo#N>              — requeue a claimed ledger entry back to pending (single-idea recovery)\n' +
      '  ai-conductor compose requeue --stale [--older-than <dur>] — bulk-recover stranded claimed ledger entries (e.g. "24h")\n' +
      '  ai-conductor compose poll                                — poll github issues → enqueue new ideas\n' +
      '  ai-conductor compose forget <owner/repo#N> [--resolved-by <reference>] — drop an intake ledger entry + label; the optional flag comments and closes the issue\n' +
      '  ai-conductor compose migrate-issue-deps [--confirm]      — one-time prose→link dependency migration ' +
      '(dry-run by default; --confirm writes)\n',
  );
  // /ai-conductor:session-command-context
}

// Real gh runner used in production is the canonical one from tracker-client.ts
// (re-exported here so other composition roots, e.g. the intake-loop CLI, can
// keep importing it from engineer-cli.ts without duplicating the wiring). It
// honors the AI_CONDUCTOR_NO_REAL_EXEC kill switch (assertRealExecAllowed) —
// unlike the old local copy this replaces.
export { makeProductionGh };

/**
 * Missing-path episodes for adapters rebuilt by compose's launch pre-poll loop.
 */
export const missingRegistrationEpisodes = new Set<string>();

/**
 * Unavailable tracker-selection episodes shared by composites rebuilt during a
 * long-running engineer process.
 */
export const trackerExclusionEpisodes = new Set<string>();

/**
 * Composition root for the github-issues intake: wires the registry reader, the
 * durable ledger + file queue, and the adapter (IntakeSource + IntakePort) over an
 * injected gh runner. The engineer loop must NOT import a concrete adapter (FR-13);
 * the CLI is the only place that may. Shared by `poll`, `claim`, the launch pre-poll,
 * and the `--source-ref` write-back on `land`/`handoff`.
 *
 * Exported (Task 17) so the production `intake-loop` CLI dispatch can reuse
 * this exact composition root instead of duplicating adapter wiring.
 */
export function buildIntake(deps: {
  engineerDir: string;
  registryPath?: string;
  gh: GhRunner;
  printErr: (s: string) => void;
  missingRegistrationEpisodes?: Set<string>;
  trackerExclusionEpisodes?: Set<string>;
  resolveActor?: () => Promise<OwnerResolution>;
  /** Operator-run compose write-back; never set by the background intake loop. */
  operatorSession?: boolean;
  /** Injectable only to observe lazy per-project backend resolution in tests. */
  resolveTrackerSelection?: typeof resolveTrackerSelection;
  events?: IntakeEventEmitter;
}): {
  reader: ReturnType<typeof createRegistryReader>;
  ledger: ReturnType<typeof createLedger>;
  queue: IntakeQueue;
  adapter: IntakeBackend;
} {
  const reader = createRegistryReader(deps.registryPath ? { registryPath: deps.registryPath } : {});
  const ledger = createLedger(join(deps.engineerDir, 'ledger.json'));
  const queue = createFileQueue(join(deps.engineerDir, 'inbox'));
  const adapter = createIntakeBackendComposite({
    backendFactories: { github: createGithubIssuesAdapter },
    resolveTrackerSelection: deps.resolveTrackerSelection ?? resolveTrackerSelection,
    registry: reader,
    ledger,
    gh: deps.gh,
    log: (m: string) => deps.printErr(m),
    missingRegistrationEpisodes: deps.missingRegistrationEpisodes,
    trackerExclusionEpisodes: deps.trackerExclusionEpisodes,
    resolveActor: deps.resolveActor,
    events: deps.events,
    operatorSession: deps.operatorSession,
  });
  return { reader, ledger, queue, adapter };
}

/**
 * Pre-poll the github-issues source and enqueue new ideas into the durable inbox,
 * returning the count enqueued. This is the launch-time half of intake: the bare
 * `ai-conductor compose` primes the inbox here so the spawned interactive host
 * session can `claim` an idea instead of starting blank. Idempotent — the ledger
 * dedups, so a re-poll enqueues nothing new. Exported for direct testing.
 */
export async function prePollIntake(deps: {
  engineerDir: string;
  registryPath?: string;
  gh: GhRunner;
  printErr: (s: string) => void;
  events?: IntakeEventEmitter;
}): Promise<number> {
  const { queue, adapter } = buildIntake({
    ...deps,
    missingRegistrationEpisodes,
    trackerExclusionEpisodes,
    events: deps.events,
  });
  const envelopes = await adapter.poll();
  for (const e of envelopes) {
    await queue.enqueue(e);
  }
  return envelopes.length;
}

// ── Main dispatch ─────────────────────────────────────────────────────────────

/**
 * Dispatch an engineer command.
 *
 * The bare `launch` kind spawns an interactive host session (the front
 * door — operator present, drives the loop). The `projects`/`land`/`handoff` primitives
 * are deterministic and spawn no host: no Node readline REPL and no headless subprocess
 * subprocess for routing or authoring (those happen in-chat in the launched session).
 */
export async function dispatchEngineer(dispatch: EngineerDispatch, opts: DispatchEngineerOpts = {}): Promise<number> {
  const print = opts.print ?? ((s: string) => process.stdout.write(s + '\n'));
  const printErr = opts.printErr ?? ((s: string) => process.stderr.write(s + '\n'));
  const gh = opts.gh ?? makeProductionGh();
  const git = opts.git ?? makeProductionGit();
  const registryPath = opts.registryPath;
  const engineerDir = opts.engineerDir;

  // This is a machine precondition, not an intake failure: refuse before any
  // command can create a worktree, branch, or claim record.
  const canSkipCapabilityProbe =
    dispatch.kind === 'guide' ||
    dispatch.kind === 'reject' ||
    dispatch.kind === 'help' ||
    dispatch.kind === 'launch-usage';
  const ghVersion = canSkipCapabilityProbe
    ? ({ kind: 'ok' } as const)
    : await (
        opts.probeGhVersion ??
        (opts.gh || opts.launchInteractive ? async () => ({ kind: 'ok' }) as const : probeGhVersion)
      )();
  if (ghVersion.kind !== 'ok') {
    if (ghVersion.kind === 'absent') {
      printErr('engineer: gh is not installed; install gh before entering DECIDE or engineer workflows.');
    } else if (ghVersion.kind === 'below-floor') {
      const { major, minor, patch } = ghVersion.version;
      printErr(
        `engineer: gh ${major}.${minor}.${patch} is below the required ` +
          `${GH_VERSION_FLOOR.major}.${GH_VERSION_FLOOR.minor}.${GH_VERSION_FLOOR.patch}; upgrade gh before entering DECIDE or engineer workflows.`,
      );
    } else {
      printErr(
        `engineer: cannot verify gh capability (${ghVersion.kind}); install or repair gh before entering DECIDE or engineer workflows.`,
      );
    }
    return 1;
  }

  if (dispatch.invokedVerb === 'engineer') {
    printErr('Warning: `engineer` is deprecated; use `compose` instead.');
  }

  const reportCorruptLedger = (error: CorruptLedgerError): number => {
    const quarantineLocation = error.quarantinePath ?? error.quarantineDiagnostic ?? 'unavailable';
    printErr(
      `engineer ${dispatch.kind}: intake ledger is corrupt at ${error.ledgerPath}; ` +
        `quarantine path: ${quarantineLocation}; ledger was not modified.`,
    );
    return 1;
  };

  try {
    switch (dispatch.kind) {
      case 'launch-usage': {
        printErr(`compose: ${dispatch.flag} requires a provider id`);
        printGuide(print);
        return 1;
      }

      // ── launch ──────────────────────────────────────────────────────────────────
      // Bare `ai-conductor compose`: drop the operator into the interactive /composer loop.
      case 'launch': {
        const launchingDirectory = process.cwd();
        const confirmAnother = opts.confirmAnother ?? promptAnother;
        const launchEnv = opts.env ?? process.env;
        const skillNameRoot = opts.skillNameRoot === undefined ? await resolveHarnessRoot() : opts.skillNameRoot;
        const composerName = await resolveSkillName(skillNameRoot, 'composer');

        // Real-spawn path only: don't nest any interactive host session. When a launcher
        // is injected (tests), there is no real nesting, so skip this guard.
        if (!opts.launchInteractive) {
          const guardEnv =
            opts.insideClaudeSession === true
              ? { ...launchEnv, CLAUDECODE: '1' }
              : opts.insideClaudeSession === false
                ? {}
                : launchEnv;
          const nestedHost = BUILT_IN_PROVIDERS.find(
            (candidate) =>
              'interactiveLaunch' in candidate &&
              candidate.interactiveLaunch.sessionMarkers.some((marker) => Boolean(guardEnv[marker])),
          );
          if (nestedHost && 'interactiveLaunch' in nestedHost) {
            print(
              `You are already inside a ${nestedHost.displayName} session — run ${nestedHost.invocationPrefix}${composerName} directly to start ` +
                'the idea→spec loop (no need to launch a nested session).',
            );
            return 0;
          }
        }

        if (!(opts.isAttachedTerminal ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY)))()) {
          printErr('compose: an interactive terminal is required to launch the composer session.');
          return 1;
        }

        const loadedConfig = opts.launchInteractive
          ? undefined
          : await (opts.loadLaunchConfig ?? loadLaunchConfig)(launchingDirectory);
        if (loadedConfig && !loadedConfig.ok) {
          printErr(`compose: ${loadedConfig.error.message}`);
          return 1;
        }
        let host: ReturnType<typeof requireProviderCapability<'interactiveLaunch'>> | undefined;
        try {
          host = loadedConfig
            ? requireProviderCapability(
                resolveComposeLaunchHost({ providerFlag: dispatch.provider, config: loadedConfig.config }),
                'interactiveLaunch',
              )
            : undefined;
        } catch (error: unknown) {
          printErr(error instanceof Error ? error.message : String(error));
          return 1;
        }
        const executable = host ? resolveProviderExecutable(host.id) : undefined;
        // One host session owns one correlation id. Worktree/resume primitives
        // inherit it; a later, untouched idea must never rediscover this run.
        let launchId = launchEnv.AI_CONDUCTOR_COMPOSE_LAUNCH_ID ?? crypto.randomUUID();
        const launchOne =
          opts.launchInteractive ??
          ((idea?: string) => {
            const prompt = `${host!.invocationPrefix}${composerName}${idea?.trim() ? ` ${idea.trim()}` : ''}`;
            return (opts.spawnHost ?? spawnInteractiveHost)(
              executable!,
              host!.interactiveLaunch.argv({
                prompt,
                permissionMode:
                  launchEnv.CONDUCT_ENGINEER_PERMISSION_MODE === 'plan'
                    ? 'default'
                    : (launchEnv.CONDUCT_ENGINEER_PERMISSION_MODE ?? 'default'),
              }),
              launchingDirectory,
              { ...launchEnv, AI_CONDUCTOR_AUTHORING_PROVIDER: host!.id, AI_CONDUCTOR_COMPOSE_LAUNCH_ID: launchId },
            );
          });

        // Intake pre-poll: prime the durable inbox before launching so the spawned
        // /composer session can `claim` a github-issue idea. Defaults to a real sweep
        // only on the production spawn path (launchInteractive not injected) so tests
        // that stub the launcher never hit the network. A CLI-supplied idea drives a
        // specific idea and skips polling. Best-effort — a poll failure never blocks
        // the launch.
        // Single-writer gate (ADR Q2): when a background brain loop is already
        // running, it owns intake polling — the interactive launcher's pre-poll
        // defers to it rather than racing to enqueue/dedup against the same ledger.
        const brainAlive = (opts.brainLoopAlive ?? brainLoopAlive)();
        const prePoll =
          opts.prePoll ??
          (opts.launchInteractive || brainAlive
            ? undefined
            : () =>
                prePollIntake({
                  engineerDir: engineerDir ?? resolveEngineerDir({}),
                  registryPath,
                  gh,
                  printErr,
                  events: opts.events,
                }));

        // Outer loop: one fresh interactive host session per idea, so each idea
        // starts with clean context. Durable state (registry, lessons, processed
        // markers) is file-backed, so a fresh process loses nothing. The skill delivers
        // a single idea's spec then asks the operator to `/quit`; on exit we offer to
        // launch the next idea in a brand-new session. (The model cannot self-`/quit`
        // an interactive session, so the operator presses `/quit` once per idea.)
        //
        // The CLI-supplied idea is one-shot: it drives only the FIRST session; later
        // loop iterations fall back to intake/chat (pendingIdea cleared after use).
        let pendingIdea = dispatch.idea;
        let lastCode = 0;
        for (;;) {
          // Preserve a caller-supplied id for its first host, then give every
          // subsequent fresh host a new correlation boundary.
          if (pendingIdea === undefined) launchId = crypto.randomUUID();
          if (!pendingIdea && prePoll) {
            try {
              const n = await prePoll();
              if (n > 0) print(`Intake: ${n} issue(s) queued.`);
            } catch (err: unknown) {
              // Best-effort: intake must never block the interactive loop.
              if (err instanceof CorruptLedgerError) {
                return reportCorruptLedger(err);
              } else {
                printErr(
                  `engineer: intake pre-poll failed (${err instanceof Error ? err.message : String(err)}) — continuing.`,
                );
              }
            }
          }
          try {
            lastCode = await launchOne(pendingIdea);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' && host) {
              printErr(
                `engineer: could not launch ${host.id} executable ${executable ?? host.defaultExecutable} (${msg}). ` +
                  `Install it or set ${host.executableOverrideEnv}; if already in a session, run ` +
                  `${host.invocationPrefix}${composerName} directly.`,
              );
            } else {
              const displayName =
                host?.displayName ?? requireProviderCapability(DEFAULT_PROVIDER, 'interactiveLaunch').displayName;
              printErr(`engineer: could not launch an interactive ${displayName} session (${msg}).`);
            }
            printGuide(print);
            return 1;
          }
          // A host can create or resume exactly one run under this correlation id.
          // Its event is the durable hand-off from the interactive process back to
          // the launcher; do not infer a run from the first worktree on disk.
          try {
            const reader = createRegistryReader(registryPath ? { registryPath } : {});
            const touched = await findComposerLaunchRun(await reader.listProjects(), launchId);
            if (touched) {
              const target = await resolveTargetRepo(touched.project.path, reader);
              const events = new ConductorEventEmitter();
              const persister = new EventPersister(
                join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'),
                events,
              );
              persister.start();
              try {
                const branch = `spec/${touched.slug}`;
                let exited = await handleComposerHostExit({
                  target,
                  branch,
                  worktree: touched.worktreePath,
                  slug: touched.slug,
                  gh,
                  git,
                  events,
                  provider: host!.id,
                  engineerDir,
                  checkpoint: opts.checkpoint,
                  printErr,
                });
                if (exited.summary) {
                  let { summary, saved, saveFailed } = exited;
                  // The provider which just authored this boundary is the
                  // active provider.  A checkpoint can predate a clean host
                  // session, so it must not select the next launcher.
                  let activeProvider = host!.id as BuiltInProviderId;
                  // Refused/failed switch attempts return to this exact durable
                  // boundary instead of silently falling through to another idea.
                  for (;;) {
                    print(
                      `Composer run ${touched.slug}: current step ${summary.nextStep}; active provider ${activeProvider}. Choices: continue, switch, hand off.`,
                    );
                    const action = await chooseComposerBoundaryAction({
                      opts,
                      slug: touched.slug,
                      step: summary.nextStep,
                      activeProvider,
                      hasRemote: Boolean(target.remote),
                      printErr,
                    });
                    if (!action) {
                      if (!canRepeatComposerBoundary(opts)) break;
                      continue;
                    }
                    if (action.action === 'handoff') {
                      if (saveFailed) {
                        printErr(
                          'compose boundary: handoff is unavailable until the local checkpoint is published; choose continue to retry.',
                        );
                        if (!canRepeatComposerBoundary(opts)) break;
                        continue;
                      }
                      await handoffComposerBoundary({
                        target,
                        branch,
                        slug: touched.slug,
                        worktree: touched.worktreePath,
                        saved,
                        gh,
                        events,
                        print,
                      });
                      break;
                    }
                    try {
                      const nextHost = requireProviderCapability(action.provider, 'interactiveLaunch');
                      const nextExecutable = resolveProviderExecutable(action.provider);
                      if (!(await (opts.providerInstalled ?? executableOnPath)(nextExecutable)))
                        throw new Error(`provider ${action.provider} is not installed.`);
                      if (action.provider !== activeProvider) {
                        const owner = await resolveDaemonOwner(
                          await readMachineOwnerConfig(),
                          gh,
                          touched.worktreePath,
                        );
                        await events.emitOrThrow({
                          type: 'composer_provider_switched',
                          slug: touched.slug,
                          step: summary.nextStep,
                          fromProvider: activeProvider,
                          toProvider: action.provider,
                          actor: owner.resolved ? owner.id : 'unresolved',
                        });
                      }
                      const name = await resolveSkillName(skillNameRoot, 'composer');
                      const prompt = `${nextHost.invocationPrefix}${name} --resume ${touched.worktreePath} --step ${summary.nextStep}\nResume context: ${JSON.stringify({ drafts: summary.drafts, acceptedArtifacts: summary.acceptedSteps.flatMap((step) => step.artifacts.map((artifact) => artifact.path)), decisions: summary.decisions, openQuestions: summary.openQuestions })}`;
                      lastCode = await (opts.spawnHost ?? spawnInteractiveHost)(
                        nextExecutable,
                        nextHost.interactiveLaunch.argv({ prompt, permissionMode: 'default' }),
                        touched.worktreePath,
                        {
                          ...launchEnv,
                          AI_CONDUCTOR_AUTHORING_PROVIDER: action.provider,
                          AI_CONDUCTOR_COMPOSE_LAUNCH_ID: launchId,
                        },
                      );
                      exited = await handleComposerHostExit({
                        target,
                        branch,
                        worktree: touched.worktreePath,
                        slug: touched.slug,
                        gh,
                        git,
                        events,
                        provider: action.provider,
                        engineerDir,
                        checkpoint: opts.checkpoint,
                        printErr,
                        priorSaveFailed: saveFailed,
                      });
                      if (!exited.summary) break;
                      ({ summary, saved, saveFailed } = exited);
                      activeProvider = action.provider;
                    } catch (error) {
                      printErr(`compose boundary: ${error instanceof Error ? error.message : String(error)}`);
                    }
                  }
                }
              } finally {
                persister.stop();
              }
            }
          } catch (error) {
            printErr(`compose boundary: ${error instanceof Error ? error.message : String(error)}`);
          }
          pendingIdea = undefined; // CLI idea is one-shot — next session is intake/chat driven.
          if (!(await confirmAnother())) return lastCode;
          print(''); // visual spacer before the next fresh session
        }
      }

      // ── guide ─────────────────────────────────────────────────────────────────
      case 'guide': {
        printGuide(print);
        return 0;
      }

      // ── reject ────────────────────────────────────────────────────────────────
      // Unknown flag on a zero/boolean-flag subcommand (#524 Story 3): fail fast
      // rather than silently ignoring the flag and running the subcommand anyway.
      case 'reject': {
        printErr(
          `compose ${dispatch.sub}: unknown flag '${dispatch.flag}' — run \`compose ${dispatch.sub} --help\` for usage.`,
        );
        return 1;
      }

      // ── help ──────────────────────────────────────────────────────────────────
      // Per-subcommand `--help`/`-h` (#524): zero side effects, single print.
      case 'help': {
        print(SUBCOMMAND_HELP[dispatch.topic as keyof typeof SUBCOMMAND_HELP] ?? '');
        return 0;
      }

      // ── phase ─────────────────────────────────────────────────────────────────
      case 'phase': {
        if (!/^[a-z0-9-]+$/.test(dispatch.phase)) {
          printErr(`compose phase: invalid phase '${dispatch.phase}'.`);
          return 1;
        }
        const slug = await (opts.resolvePlanReviewFeatureSlug ?? resolvePlanReviewFeatureSlug)(dispatch.worktree);
        if (!slug) {
          printErr(`compose phase: worktree '${dispatch.worktree}' must be on a canonical spec/<slug> branch.`);
          return 1;
        }
        if (!opts.paneLabelRunner) return 0;
        await labelComposerPane({
          slug,
          phase: dispatch.phase,
          env: opts.env ?? process.env,
          run: opts.paneLabelRunner,
          warn: printErr,
        });
        return 0;
      }

      // ── projects ──────────────────────────────────────────────────────────────
      case 'projects': {
        const reader = createRegistryReader(registryPath ? { registryPath } : {});
        const projects = await reader.listProjects();
        print(JSON.stringify(projects));
        return 0;
      }

      // ── dep-audit ──────────────────────────────────────────────────────────────
      // Resolve the local registry before constructing the tracker so an unknown
      // project is a local refusal with no network/read-side effect.
      case 'dep-audit': {
        const reader = createRegistryReader(registryPath ? { registryPath } : {});
        const projects = await reader.listProjects();
        const record = projects.find((project) => project.name === dispatch.project);
        if (!record) {
          printErr(`compose dep-audit: project "${dispatch.project}" not found in registry.`);
          return 1;
        }
        const repository = dependencyRepository(record);
        const tracker = opts.createDependencyTracker ?? (() => createGithubTrackerClient(gh));
        const result = await sweepDependencyDrift({ repository, tracker: tracker(), cwd: record.path });
        print(formatDependencyDrift(result));
        return 0;
      }

      // ── worktree ────────────────────────────────────────────────────────────────
      // `ai-conductor engineer worktree --project <n> --idea "<i>"`: create the per-idea
      // isolated worktree the skill authors + lands in. Strict-abort (FR-7): a failure
      // makes zero mutation to the primary tree and returns exit 1. Prints
      // `{ slug, branch, worktreePath, reconcile }` on success.
      case 'worktree': {
        const { project: projectName, idea, sourceRef, body } = dispatch;
        const reader = createRegistryReader(registryPath ? { registryPath } : {});
        const allProjects = await reader.listProjects();
        const record = allProjects.find((p) => p.name === projectName);
        if (!record) {
          printErr(`engineer worktree: project "${projectName}" not found in registry.`);
          return 1;
        }

        let target: Awaited<ReturnType<typeof resolveTargetRepo>>;
        try {
          target = await resolveTargetRepo(record.path, reader);
        } catch (err: unknown) {
          printErr(`engineer worktree: ${err instanceof Error ? err.message : String(err)}`);
          return 1;
        }

        // FR-13: when --source-ref is given without an explicit --body, the live issue
        // wins: read it through the canonical tracker seam so the injected runner stays
        // the sole external boundary. The claim record persisted at claim time is only
        // the offline fallback, and using it is reported. An explicit --body always wins.
        let resolvedBody = body;
        let inbound: Envelope['inbound'];
        if (sourceRef) {
          const engDir = engineerDir ?? resolveEngineerDir({});
          const record = await loadClaimRecord(engDir, sourceRef);
          inbound = record?.inbound;

          if (resolvedBody == null) {
            try {
              const fetched = await fetchSanitizedIssueBody(gh, sourceRef, target.canonicalPath);
              if (fetched) {
                resolvedBody = fetched.text;
                inbound = fetched.inbound;
              }
            } catch {
              // Tracker reachability must not prevent offline worktree creation.
            }
            if (resolvedBody == null && record?.body != null) {
              resolvedBody = record.body;
              printErr(
                `engineer worktree: staged outcomes for ${sourceRef} from the stored claim record, ` +
                  `not the live issue, which could not be read.`,
              );
            }
          }

          if (resolvedBody == null) {
            printErr(
              `engineer worktree: no intake outcome layer was staged for ${sourceRef}; ` +
                `the source body could not be resolved. Supply it with --body to stage ${INTAKE_OUTCOMES_RELATIVE_PATH}.`,
            );
          }
        }

        try {
          const wt = await createEngineerWorktree(target.canonicalPath, idea, (m) => printErr(m), {
            sourceRef,
            body: resolvedBody,
          });
          if (opts.paneLabelRunner) {
            await labelComposerPane({
              slug: wt.slug,
              phase: 'worktree',
              env: opts.env ?? process.env,
              run: opts.paneLabelRunner,
              warn: printErr,
            });
          }
          // The occurrence rides the one telemetry spine. This CLI process owns no
          // long-lived bus, so it builds the spine for the duration of the emit —
          // a ConductorEventEmitter with EventPersister attached to the canonical
          // `<worktree>/.pipeline/events.jsonl` — exactly as the `operator_rewind`
          // emit in `engine/rewind.ts` does. No sibling ledger and no bespoke
          // format: one union, one reader path. Best-effort — a persistence failure
          // reports on stderr and never fails worktree creation.
          if (sourceRef && inbound) {
            const events = new ConductorEventEmitter();
            const persister = new EventPersister(join(wt.worktreePath, '.pipeline', 'events.jsonl'), events);
            try {
              persister.start();
              await events.emitOrThrow({
                type: 'intake_inbound_sanitized',
                sourceRef,
                neutralizations: inbound.neutralizations,
                digest: inbound.digest,
              });
            } catch (err) {
              printErr(
                `engineer worktree: could not record inbound intake event: ${err instanceof Error ? err.message : String(err)}`,
              );
            } finally {
              persister.stop();
            }
          }
          const launchId = (opts.env ?? process.env).AI_CONDUCTOR_COMPOSE_LAUNCH_ID;
          if (launchId) {
            const events = new ConductorEventEmitter();
            const persister = new EventPersister(
              join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'),
              events,
            );
            persister.start();
            try {
              const owner = await resolveDaemonOwner(await readMachineOwnerConfig(), gh, target.canonicalPath);
              await events.emitOrThrow({
                type: 'composer_run_started',
                slug: wt.slug,
                worktreePath: wt.worktreePath,
                launchId,
                provider: (opts.env ?? process.env).AI_CONDUCTOR_AUTHORING_PROVIDER ?? DEFAULT_PROVIDER,
                actor: owner.resolved ? owner.id : 'unresolved',
              });
            } finally {
              persister.stop();
            }
          }
          print(JSON.stringify({ kind: 'worktree', ...wt }));
          return 0;
        } catch (err: unknown) {
          printErr(`engineer worktree: ${err instanceof Error ? err.message : String(err)}`);
          return 1;
        }
      }

      case 'plan-review': {
        const {
          project: projectName,
          worktree,
          accept,
          acknowledge,
          reason,
          maxPromptChars,
          invalidMaxPromptChars,
        } = dispatch;
        if (invalidMaxPromptChars) {
          printErr('engineer plan-review: --max-prompt-chars must be a positive integer');
          return 1;
        }
        if (maxPromptChars !== undefined && (accept || acknowledge)) {
          printErr('engineer plan-review: --max-prompt-chars applies only to a review run');
          return 1;
        }
        await labelPrimitivePane(worktree, 'plan-review', opts, printErr);
        const reader = createRegistryReader(registryPath ? { registryPath } : {});
        const record = (await reader.listProjects()).find((project) => project.name === projectName);
        if (!record) {
          printErr(`engineer plan-review: project "${projectName}" not found in registry.`);
          return 1;
        }
        let target: Awaited<ReturnType<typeof resolveTargetRepo>>;
        try {
          target = await resolveTargetRepo(record.path, reader);
        } catch (error) {
          printErr(`engineer plan-review: ${error instanceof Error ? error.message : String(error)}`);
          return 1;
        }
        const configResult = await loadMergedConfig(worktree);
        if (!configResult.ok) {
          printErr(`engineer plan-review: ${configResult.error.message}`);
          return 1;
        }
        const planStem = await resolvePlanReviewFeatureSlug(worktree);
        if (!planStem) {
          printErr(
            `engineer plan-review: worktree must be on a canonical spec/<slug> branch to resolve its active feature plan.`,
          );
          return 1;
        }
        try {
          await access(join(worktree, '.docs', 'plans', `${planStem}.md`));
        } catch {
          printErr(`engineer plan-review: active feature plan .docs/plans/${planStem}.md is required in the worktree.`);
          return 1;
        }
        const events = new ConductorEventEmitter();
        const persister = new EventPersister(join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'), events);
        persister.start();
        try {
          if (accept)
            await acceptPlanReviewFinding({
              worktreePath: worktree,
              planStem,
              findingId: accept,
              reason: reason ?? '',
              emit: async (event) => events.emitOrThrow(event),
            });
          else if (acknowledge)
            await acknowledgePlanReviewChanges({
              worktreePath: worktree,
              canonicalPath: target.canonicalPath,
              planStem,
              reason: reason ?? '',
            });
          else {
            const registry = new PluginRegistry();
            registerBuiltInLlmProviders(registry, {
              codexDoctorTimeoutMs: (configResult.config.codex_doctor_timeout_seconds ?? 10) * 1_000,
            });
            registry.markInitialized();
            const configuredProviders = Array.isArray(configResult.config.llm_provider)
              ? configResult.config.llm_provider
              : configResult.config.llm_provider
                ? [configResult.config.llm_provider]
                : undefined;
            let ledgerError: string | undefined;
            const safeEmit = async (event: any) => {
              try {
                await events.emitOrThrow(event);
              } catch (error) {
                ledgerError ??= error instanceof Error ? error.message : String(error);
              }
            };
            const artifact = await (opts.runPlanReview ?? runPlanReview)({
              worktreePath: worktree,
              canonicalPath: target.canonicalPath,
              planStem,
              config: configResult.config,
              runtimes: createProviderRuntimeSet(registry, undefined, configResult.config),
              sessions: new ProviderSessionStore(),
              configuredProviders,
              env: opts.env,
              providerExecutor: opts.providerExecutor,
              emit: safeEmit,
              onNotice: printErr,
              maxPromptChars: maxPromptChars ?? configResult.config.plan_review?.max_prompt_chars,
            });
            if (ledgerError) printErr(`engineer plan-review: event ledger write failed: ${ledgerError}`);
            if (!artifact.findings.some((finding) => finding.severity === 'blocking')) print('plan review clean');
          }
          return 0;
        } catch (error) {
          printErr(`engineer plan-review: ${error instanceof Error ? error.message : String(error)}`);
          return 1;
        } finally {
          persister.stop();
        }
      }

      // ── land ──────────────────────────────────────────────────────────────────
      case 'land': {
        const {
          project: projectName,
          idea,
          worktree,
          sourceRef,
          dependsOn = [],
          declinedDependencies = [],
          skipDependencyCheck,
        } = dispatch;
        await labelPrimitivePane(worktree, 'land', opts, printErr);
        const reader = createRegistryReader(registryPath ? { registryPath } : {});
        const allProjects = await reader.listProjects();
        const record = allProjects.find((p) => p.name === projectName);
        if (!record) {
          printErr(`engineer land: project "${projectName}" not found in registry.`);
          return 1;
        }

        let target: Awaited<ReturnType<typeof resolveTargetRepo>>;
        try {
          target = await resolveTargetRepo(record.path, reader);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          printErr(`engineer land: ${msg}`);
          return 1;
        }

        // Owner-gate (adr-2026-06-30-*): the daemon that later builds this spec
        // resolves ITS owner from the machine config (`spec_owner`), so stamp the
        // spec with the SAME source here. Read the machine config for `ownerConfig`
        // (D1) and thread the in-scope `gh` runner for the login fallback; landSpec
        // resolves configured spec_owner → gh login → un-owned (omits the `Owner:`
        // line). Reading from the user config never crashes the land.
        // ADR-1 naming: `ownerConfig`/`specOwner`, never a bare `owner`.
        const ownerConfig = await readMachineOwnerConfig();

        // Fail-fast identity check (Slice B Story 1): resolve the identity chain
        // BEFORE entering landSpec. If unresolved, exit immediately with actionable
        // error and do NOT proceed to landSpec (which would commit a spec with no
        // owner stamping).
        const identity = await resolveDaemonOwner(ownerConfig, gh, target.canonicalPath);
        if (!identity.resolved) {
          printErr(
            'Cannot land spec: identity unresolved. Resolve one of:\n' +
              '  1. Set spec_owner in ~/.ai-conductor/config.yml\n' +
              '  2. Authenticate via: gh auth login',
          );
          return 1;
        }

        let result: Awaited<ReturnType<typeof landSpec>>;
        try {
          result = await landSpec(
            { name: target.name, canonicalPath: target.canonicalPath },
            idea,
            worktree,
            sourceRef,
            {
              ownerConfig,
              gh,
              dependencyGit: async (args) => {
                try {
                  const result = await git(args, { cwd: target.canonicalPath });
                  return { exitCode: 0, stdout: result.stdout, stderr: '' };
                } catch (error) {
                  return {
                    exitCode: 1,
                    stdout: '',
                    stderr: error instanceof Error ? error.message : String(error),
                  };
                }
              },
              acceptedDependencies: dependsOn,
              declinedDependencies,
              skipDependencyCheck,
            },
          );
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (err instanceof LandGateError && err.dependency) {
            renderLandDependencyDecision(err.dependency, print);
          }
          // Keep-on-failure (FR-6): the per-idea worktree is retained for inspection —
          // report WHERE it is so retention is actionable, not silent clutter.
          printErr(`engineer land: ${msg}`);
          printErr(`engineer land: worktree kept for inspection at "${worktree}".`);
          if (err instanceof TargetPathMissingError) {
            return 1;
          }
          try {
            const rejection = classifyLandGateRejection(err);
            const events = new ConductorEventEmitter();
            // D2 of adr-2026-08-08: one writer per ledger file. The compose loop is a
            // separate process from the engine, so it owns its own sibling ledger
            // (`composer-events.jsonl`, same ConductorEvent schema) at the target
            // root; readers merge by `ts`.
            const persister = new EventPersister(
              join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'),
              events,
            );
            persister.start();
            try {
              await events.emitOrThrow({
                type: 'land_gate_rejected',
                ...rejection,
                project: target.name,
                worktreePath: worktree,
                ...(sourceRef ? { sourceRef } : {}),
              });
            } finally {
              persister.stop();
            }
          } catch (recordingError) {
            printErr(
              `engineer land: could not record rejection event: ${recordingError instanceof Error ? recordingError.message : String(recordingError)}`,
            );
          }
          return 1;
        }

        if (result.manifestChanged) {
          try {
            const events = new ConductorEventEmitter();
            const persister = new EventPersister(
              join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'),
              events,
            );
            persister.start();
            try {
              await events.emitOrThrow({
                type: 'feature_artifacts_registered',
                slug: result.slug,
                added: result.added.map(({ kind, path }) => ({ kind, path })),
              });
            } finally {
              persister.stop();
            }
          } catch (error) {
            printErr(
              `engineer land: could not record artifact registration event: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }

        // Intake write-back (FR-36): when this idea originated from a github issue,
        // comment "Routed to <repo>" and advance the ledger to `routed`. Advisory —
        // a gh failure never fails a successful land.
        if (sourceRef) {
          const engDir = engineerDir ?? resolveEngineerDir({});
          const { ledger, adapter } = buildIntake({
            engineerDir: engDir,
            registryPath,
            gh,
            printErr,
            resolveActor: opts.intakeResolveActor,
            events: opts.events,
            operatorSession: true,
          });
          await reportRouted({ source: GITHUB_ISSUES_SOURCE, sourceRef, port: adapter, ledger }, target.name);
        }

        if (result.dependency) {
          renderLandDependencyDecision(result.dependency, print);
        }

        // The dependency decision is deliberately post-commit.  A failed or
        // refused GitHub write must leave the landed spec intact, be reported in
        // the decision event, and never be mistaken for a pre-commit land gate.
        if (sourceRef && result.dependency) {
          const { proposals, decision } = result.dependency;
          const writes: Array<{ target: string; status: string; reason?: string }> = [];
          try {
            if (decision.kind === 'proceed') {
              const operations = createGuardedGithubOperationRunner(gh, {
                cwd: target.canonicalPath,
                intake: createGithubIntakeAuthorization({
                  gh,
                  cwd: target.canonicalPath,
                  resolveActor: async () => identity,
                }),
              });
              for (const dependency of decision.accepted) {
                try {
                  const [write] = await createDependencyLinks(
                    [
                      {
                        source: sourceRef,
                        target: dependency,
                        kind: 'depends-on',
                        blocked_by: true,
                      },
                    ],
                    {
                      gh,
                      operations,
                      actor: identity.id,
                      cwd: target.canonicalPath,
                    },
                  );
                  if (write) writes.push({ target: dependency, status: write.status });
                  else
                    writes.push({ target: dependency, status: 'failed', reason: 'dependency link produced no result' });
                } catch (error) {
                  const reason = error instanceof Error ? error.message : String(error);
                  writes.push({ target: dependency, status: 'failed', reason });
                  printErr(`engineer land: dependency write failed for ${dependency}: ${reason}`);
                }
              }
            }
          } catch (error) {
            // Keep a durable decision record even if construction of the guarded
            // write seam itself fails unexpectedly.
            const reason = error instanceof Error ? error.message : String(error);
            printErr(`engineer land: dependency write setup failed: ${reason}`);
            for (const dependency of decision.kind === 'proceed' ? decision.accepted : []) {
              writes.push({ target: dependency, status: 'failed', reason });
            }
          }

          try {
            const events = new ConductorEventEmitter();
            const persister = new EventPersister(
              join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'),
              events,
            );
            persister.start();
            try {
              await events.emitOrThrow({
                type: 'land_dependency_decided',
                repository: parseSourceRef(sourceRef)?.repo ?? sourceRef,
                sourceRef,
                proposals: proposals.kind === 'computed' ? proposals.proposals.map((proposal) => proposal.target) : [],
                accepted: decision.kind === 'proceed' ? decision.accepted : [],
                declined: decision.kind === 'proceed' ? decision.declined : [],
                skipped: decision.kind === 'proceed' ? decision.skipped : null,
                writes,
              });
            } finally {
              persister.stop();
            }
          } catch (error) {
            printErr(
              `engineer land: could not record dependency decision event: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        print(JSON.stringify(result));
        return 0;
      }

      // ── checkpoint ────────────────────────────────────────────────────────────
      case 'checkpoint':
        return runCheckpointCommand({ dispatch, opts, registryPath, engineerDir, gh, git, print, printErr });

      // ── resume ────────────────────────────────────────────────────────────────
      case 'resume': {
        try {
          // Host capability and nesting are entry conditions, not post-attach
          // cleanup.  Refusal here must leave the remote and worktree untouched.
          const provider = (dispatch.provider ?? DEFAULT_PROVIDER) as BuiltInProviderId;
          const host = requireProviderCapability(provider, 'interactiveLaunch');
          const executable = resolveProviderExecutable(provider);
          const environment = opts.env ?? process.env;
          const nestedHost = BUILT_IN_PROVIDERS.find(
            (candidate) =>
              'interactiveLaunch' in candidate &&
              candidate.interactiveLaunch.sessionMarkers.some((marker) => Boolean(environment[marker])),
          );
          if (nestedHost) {
            const detected = nestedHost.displayName;
            throw new Error(
              `You are already inside a ${detected} session — run ${host.invocationPrefix}composer directly to resume (no need to launch a nested session).`,
            );
          }
          if (!opts.spawnHost && !(await (opts.providerInstalled ?? executableOnPath)(executable)))
            throw new Error(`compose resume: provider ${provider} is not installed.`);
          const launchId = (opts.env ?? process.env).AI_CONDUCTOR_COMPOSE_LAUNCH_ID ?? crypto.randomUUID();
          const result = opts.resume
            ? await opts.resume(dispatch)
            : await (async () => {
                const { target, repository } = await resolveComposerResumeTarget({ dispatch, registryPath });
                const resolveBranch = async (selector: ResumeTarget) => {
                  if (selector.kind === 'branch') {
                    if (!target.remote) return { branch: selector.branch };
                    try {
                      const stdout = await runTrackerRepositoryRead(
                        gh,
                        target.canonicalPath,
                        'pull-request.read',
                        repository,
                        { kind: 'repository' },
                        ['pr', 'view', selector.branch, '--repo', repository, '--json', 'url'],
                      );
                      const parsed = JSON.parse(stdout || '{}') as { url?: unknown };
                      return {
                        branch: selector.branch,
                        ...(typeof parsed.url === 'string' ? { draftPrUrl: parsed.url } : {}),
                      };
                    } catch (error) {
                      const message = error instanceof Error ? error.message : String(error);
                      if (/no pull requests? found|could not resolve to a pull request|not found/i.test(message))
                        return { branch: selector.branch };
                      throw error;
                    }
                  }
                  if (selector.kind === 'pr') {
                    const stdout = await runTrackerRepositoryRead(
                      gh,
                      target.canonicalPath,
                      'pull-request.read',
                      repository,
                      { kind: 'pull-request', number: selector.number },
                      ['pr', 'view', String(selector.number), '--repo', repository, '--json', 'headRefName,url,body'],
                    );
                    const parsed = JSON.parse(stdout || '{}') as { headRefName?: string; url?: string; body?: string };
                    return parsed.headRefName?.startsWith('spec/')
                      ? { branch: parsed.headRefName, draftPrUrl: parsed.url }
                      : undefined;
                  }
                  const local = await createLedger(join(engineerDir ?? resolveEngineerDir({}), 'ledger.json')).get(
                    GITHUB_ISSUES_SOURCE,
                    `${selector.repository}#${selector.number}`,
                  );
                  if (local?.branch?.startsWith('spec/')) return { branch: local.branch, draftPrUrl: local.draftPrUrl };
                  const stdout = await runTrackerRepositoryRead(
                    gh,
                    target.canonicalPath,
                    'pull-request.read',
                    selector.repository,
                    { kind: 'repository' },
                    ['pr', 'list', '--repo', selector.repository, '--state', 'open', '--json', 'headRefName,url,body'],
                  );
                  const sourceRef = `${selector.repository}#${selector.number}`;
                  const found = (
                    JSON.parse(stdout || '[]') as Array<{ headRefName?: string; url?: string; body?: string }>
                  ).find(
                    (item) =>
                      item.headRefName?.startsWith('spec/') &&
                      new RegExp(
                        `(?:^|\\n)Refs\\s+${sourceRef.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}(?:\\s|$)`,
                        'm',
                      ).test(item.body ?? ''),
                  );
                  return found?.headRefName ? { branch: found.headRefName, draftPrUrl: found.url } : undefined;
                };
                const owner = await (
                  opts.resolveResumeOwner ??
                  (async () => resolveDaemonOwner(await readMachineOwnerConfig(), gh, target.canonicalPath))
                )();
                if (!owner.resolved)
                  throw new Error(
                    'compose resume: machine identity is unresolved; configure spec_owner or authenticate with gh',
                  );
                const events = new ConductorEventEmitter();
                const persister = new EventPersister(
                  join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'),
                  events,
                );
                persister.start();
                try {
                  const resumed = await resumeComposerRun(dispatch.target, {
                    resolveBranch,
                    fetch: target.remote
                      ? async (branch) => {
                          const fetched = await git(['fetch', 'origin', branch], { cwd: target.canonicalPath });
                          if ((fetched.exitCode ?? 0) !== 0)
                            throw new Error(`could not fetch origin ${branch}: ${fetched.stdout}`);
                        }
                      : undefined,
                    localState: reconcileComposerResumeLocalState({ target, opts, git }),
                    attach: attachComposerResumeWorktree({ target, git, requestedTarget: dispatch.target }),
                    ownership: async ({ worktree, slug, branch }) => {
                      // The fetched remote branch, not an unpushed local retry,
                      // is the ownership authority. A prior take-over commit can
                      // therefore be retried only after the approval bound to its
                      // guarded push is obtained again.
                      const remoteOwner = target.remote
                        ? await composerCommittedMarkerOwner(git, worktree, `origin/${branch}`, slug)
                        : undefined;
                      const localOwner = await composerCommittedMarkerOwner(git, worktree, branch, slug);
                      const committedOwner = remoteOwner ?? localOwner;
                      const daemonSession = Boolean((opts.env ?? process.env).CONDUCT_DAEMON_SESSION);
                      const interactive = (
                        opts.isAttachedTerminal ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY))
                      )();
                      if (!committedOwner || committedOwner === owner.id) return 'unchanged';
                      const approved =
                        !daemonSession && interactive
                          ? opts.confirmComposerTakeover
                            ? await opts.confirmComposerTakeover({ previousOwner: committedOwner, branch })
                            : await promptComposerTakeover(committedOwner, branch)
                          : false;
                      const mode = resumeOwnershipMode({
                        committedOwner,
                        machineOwner: owner.id,
                        daemonSession,
                        interactive,
                        approved,
                      });
                      if (mode !== 'taken-over') {
                        printErr(
                          `compose resume: run remains owned by ${committedOwner} and stays local until interactive take-over.`,
                        );
                        return 'local-only';
                      }
                      const repository = target.remote ? parseGhRepo(target.remote)?.toLowerCase() : undefined;
                      if (!repository)
                        throw new Error('compose resume: take-over publication requires a GitHub remote.');
                      const approvalRequest = {
                        operation: 'remote-ref.push' as const,
                        access: 'remote-ref-write' as const,
                        target: { repository, kind: 'remote-ref' as const, ref: `refs/heads/${branch}` },
                        context: { actor: owner.id },
                      };
                      const confirmation =
                        opts.githubOperationConfirmation ?? createTerminalGithubOperationConfirmation();
                      const approval = await requestExplicitGithubOperationApproval(approvalRequest, confirmation);
                      if (approval.kind !== 'approved') {
                        printErr(
                          `compose resume: take-over publication was refused; ${committedOwner} remains the owner and this run stays local until interactive take-over.`,
                        );
                        return 'local-only';
                      }
                      // An earlier approved push can fail after this local commit.
                      // Reuse that durable re-stamp on retry instead of attempting
                      // an empty second commit.
                      if (localOwner !== owner.id) {
                        await writeIntakeMarker(worktree, slug, undefined, owner.id);
                        const recordPath = join(worktree, '.docs', 'composer-runs', `${slug}.json`);
                        try {
                          const record = parseRunRecord(await readFile(recordPath, 'utf8'));
                          await writeFile(
                            recordPath,
                            serializeRunRecord({
                              ...record,
                              ownerHistory: [...record.ownerHistory, { actor: owner.id, at: new Date().toISOString() }],
                            }),
                            'utf8',
                          );
                        } catch (error) {
                          if (!(error instanceof Error) || !/ENOENT/.test(error.message)) throw error;
                        }
                        const add = await git(['add', '--', '.docs/intake', '.docs/composer-runs'], { cwd: worktree });
                        if ((add.exitCode ?? 0) !== 0)
                          throw new Error(`compose resume: could not stage take-over: ${add.stdout}`);
                        const commit = await git(
                          [
                            'commit',
                            '-m',
                            withDaemonCoAuthorTrailer(`composer take-over: ${slug} ${committedOwner} to ${owner.id}`),
                          ],
                          { cwd: worktree },
                        );
                        if ((commit.exitCode ?? 0) !== 0)
                          throw new Error(`compose resume: could not commit take-over: ${commit.stdout}`);
                      }
                      const publication = initialSpecPublication(target, branch, worktree, gh, git, events);
                      const pushed = await executeRemoteGit(['push', '-u', 'origin', `HEAD:refs/heads/${branch}`], {
                        ...publication.remote,
                        explicitApproval: { capability: approval.capability, request: approvalRequest },
                      });
                      if (pushed.kind !== 'executed') {
                        printErr(
                          `compose resume: take-over commit remains local; ${committedOwner} remains the remote owner until an approved take-over push succeeds.`,
                        );
                        return 'local-only';
                      }
                      return 'taken-over';
                    },
                    sourceRef: composerSourceRef,
                    readArtifact: async (worktree, path) => readFile(join(worktree, path)),
                    recordDeciding: async ({ branch, draftPrUrl, sourceRef }) => {
                      // Reconstruct durable intake state from the branch when the
                      // launcher resumes a run after a process boundary.
                      const intakeRef = sourceRef ?? (dispatch.target.includes('#') ? dispatch.target : undefined);
                      await recordDecidingIntakeLedger(engineerDir, { sourceRef: intakeRef, branch, draftPrUrl });
                    },
                    emit: async (event) =>
                      events.emitOrThrow({
                        type: 'composer_run_resumed',
                        slug: event.slug,
                        provider: dispatch.provider ?? DEFAULT_PROVIDER,
                        actor: owner.resolved ? owner.id : 'unresolved',
                        previousActor: event.previousActor,
                        previousProvider: event.previousProvider,
                        ownership: event.ownership,
                        worktreePath: event.worktreePath,
                        launchId,
                      }),
                  });
                  const composerName = await resolveSkillName(opts.skillNameRoot ?? null, 'composer');
                  // This is deliberately part of the host prompt, before spawn:
                  // printing it after the host exits cannot resume its context.
                  const prompt = `${host.invocationPrefix}${composerName} --resume ${resumed.worktree} --step ${resumed.context.nextStep}\nResume context: ${JSON.stringify(resumed.context)}`;
                  await (opts.spawnHost ?? spawnInteractiveHost)(
                    executable,
                    host.interactiveLaunch.argv({ prompt, permissionMode: 'default' }),
                    resumed.worktree,
                    {
                      ...(opts.env ?? process.env),
                      AI_CONDUCTOR_AUTHORING_PROVIDER: provider,
                      AI_CONDUCTOR_COMPOSE_LAUNCH_ID: launchId,
                    },
                  );
                  const branch = resumed.context.branch;
                  const slug = resumed.context.slug;
                  const exited = await handleComposerHostExit({
                    target,
                    branch,
                    worktree: resumed.worktree,
                    slug,
                    gh,
                    git,
                    events,
                    provider,
                    engineerDir,
                    resolveOwner: async () => owner,
                    checkpoint: opts.checkpoint,
                    printErr,
                  });
                  if (exited.summary) {
                    let { summary, saved, saveFailed } = exited;
                    // The just-exited host, rather than its last checkpoint,
                    // owns the next continue choice.  A clean session may not
                    // have written a checkpoint at all.
                    let activeProvider = provider;
                    for (;;) {
                      print(
                        `Composer run ${slug}: current step ${summary.nextStep}; active provider ${activeProvider}. Choices: continue, switch, hand off.`,
                      );
                      const action = await chooseComposerBoundaryAction({
                        opts,
                        slug,
                        step: summary.nextStep,
                        activeProvider,
                        hasRemote: Boolean(target.remote),
                        printErr,
                      });
                      if (!action) {
                        if (!canRepeatComposerBoundary(opts)) break;
                        continue;
                      }
                      if (action.action === 'handoff') {
                        if (saveFailed) {
                          printErr(
                            'compose boundary: handoff is unavailable until the local checkpoint is published; choose continue to retry.',
                          );
                          if (!canRepeatComposerBoundary(opts)) break;
                          continue;
                        }
                        await handoffComposerBoundary({
                          target,
                          branch,
                          slug,
                          worktree: resumed.worktree,
                          saved,
                          gh,
                          events,
                          print,
                        });
                        break;
                      }
                      try {
                        const nextHost = requireProviderCapability(action.provider, 'interactiveLaunch');
                        const nextExecutable = resolveProviderExecutable(action.provider);
                        if (!(await (opts.providerInstalled ?? executableOnPath)(nextExecutable)))
                          throw new Error(`provider ${action.provider} is not installed.`);
                        if (action.provider !== activeProvider) {
                          await events.emitOrThrow({
                            type: 'composer_provider_switched',
                            slug,
                            step: summary.nextStep,
                            fromProvider: activeProvider,
                            toProvider: action.provider,
                            actor: owner.id,
                          });
                        }
                        const name = await resolveSkillName(opts.skillNameRoot ?? null, 'composer');
                        const nextPrompt = `${nextHost.invocationPrefix}${name} --resume ${resumed.worktree} --step ${summary.nextStep}\nResume context: ${JSON.stringify({ drafts: summary.drafts, acceptedArtifacts: summary.acceptedSteps.flatMap((step) => step.artifacts.map((artifact) => artifact.path)), decisions: summary.decisions, openQuestions: summary.openQuestions })}`;
                        await (opts.spawnHost ?? spawnInteractiveHost)(
                          nextExecutable,
                          nextHost.interactiveLaunch.argv({ prompt: nextPrompt, permissionMode: 'default' }),
                          resumed.worktree,
                          {
                            ...(opts.env ?? process.env),
                            AI_CONDUCTOR_AUTHORING_PROVIDER: action.provider,
                            AI_CONDUCTOR_COMPOSE_LAUNCH_ID: launchId,
                          },
                        );
                        const nextExited = await handleComposerHostExit({
                          target,
                          branch,
                          worktree: resumed.worktree,
                          slug,
                          gh,
                          git,
                          events,
                          provider: action.provider,
                          engineerDir,
                          resolveOwner: async () => owner,
                          checkpoint: opts.checkpoint,
                          printErr,
                          priorSaveFailed: saveFailed,
                        });
                        if (!nextExited.summary) break;
                        ({ summary, saved, saveFailed } = nextExited);
                        activeProvider = action.provider;
                      } catch (error) {
                        printErr(`compose boundary: ${error instanceof Error ? error.message : String(error)}`);
                      }
                    }
                  }
                  return resumed;
                } finally {
                  persister.stop();
                }
              })();
          print(JSON.stringify({ kind: 'resume', ...result }));
          return 0;
        } catch (error) {
          printErr(`engineer resume: ${error instanceof Error ? error.message : String(error)}`);
          return 1;
        }
      }

      // ── handoff ───────────────────────────────────────────────────────────────
      case 'handoff': {
        const { project: projectName, branch, worktree, sourceRef } = dispatch;
        await labelPrimitivePane(worktree, 'handoff', opts, printErr);
        const reader = createRegistryReader(registryPath ? { registryPath } : {});
        const allProjects = await reader.listProjects();
        const record = allProjects.find((p) => p.name === projectName);
        if (!record) {
          printErr(`engineer handoff: project "${projectName}" not found in registry.`);
          return 1;
        }

        let target: Awaited<ReturnType<typeof resolveTargetRepo>>;
        try {
          target = await resolveTargetRepo(record.path, reader);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          printErr(`engineer handoff: ${msg}`);
          return 1;
        }

        let handoffResult: Awaited<ReturnType<typeof openSpecPr>>;
        // Compose handoff is a separate CLI process, so it owns this canonical
        // composer ledger for its guarded publication lifetime.
        const events = new ConductorEventEmitter();
        const persister = new EventPersister(join(target.canonicalPath, '.pipeline', 'composer-events.jsonl'), events);
        try {
          persister.start();
          const publication =
            opts.handoffPublication ??
            (target.remote ? initialSpecPublication(target, branch, worktree, gh, git, events) : undefined);
          handoffResult = await openSpecPr(target, branch, {
            gitRunner: git,
            runner: async (args, runnerOpts) => {
              const cwd = runnerOpts?.cwd ?? worktree;
              const r = await gh(args, { cwd });
              return { stdout: r.stdout, stderr: '' };
            },
            findExistingSpecPr: () =>
              findExistingSpecPullRequest(
                async (args, runnerOpts) => {
                  const cwd = runnerOpts?.cwd ?? worktree;
                  const r = await gh(args, { cwd });
                  return { stdout: r.stdout, stderr: '' };
                },
                publication!.repository,
                branch,
                worktree,
              ),
            // gh runs in the per-idea worktree (checked out on spec/<slug>) — FR-4.
            worktreePath: worktree,
            ledgerOpts: engineerDir ? { engineerDir } : {},
            deliveryRecorded: async () => {
              if (!sourceRef) return false;
              const ledger = createLedger(join(engineerDir ?? resolveEngineerDir({}), 'ledger.json'));
              return (await ledger.get(GITHUB_ISSUES_SOURCE, sourceRef))?.status === 'done';
            },
            // Link the spec PR to its issue with a non-closing `Refs` (does not
            // close — the daemon's implementation PR closes it on merge).
            sourceRef,
            publication,
            events,
            // Post-create writes are non-fatal; never let a refusal pass silently (#2703).
            log: (msg: string) => printErr(`engineer handoff: ${msg}`),
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          printErr(`engineer handoff: PR open failed: ${msg}`);
          // Handoff FAILED (e.g. no PR URL parsed): keep the worktree for inspection
          // (FR-6) — do NOT remove it. Work is preserved on the branch; report the
          // retained worktree path so retention is actionable.
          printErr(`engineer handoff: worktree kept for inspection at "${worktree}".`);

          // Task 9: Record branch evidence in the ledger if sourceRef is present.
          // This enables the operator to retry via `engineer resolve` if the write-back
          // fails. Non-fatal: if the ledger write fails, continue with exit 0.
          if (sourceRef) {
            try {
              const engDir = engineerDir ?? resolveEngineerDir({});
              const ledger = createLedger(join(engDir, 'ledger.json'));
              const entry = await ledger.get(GITHUB_ISSUES_SOURCE, sourceRef);
              if (entry) {
                await ledger.transition(GITHUB_ISSUES_SOURCE, sourceRef, entry.status, {
                  branch,
                  ...(entry.prUrl ? { prUrl: entry.prUrl } : {}),
                });
              }
            } catch (e: unknown) {
              if (e instanceof CorruptLedgerError) {
                throw e;
              } else {
                printErr(`Failed to record branch evidence: ${e instanceof Error ? e.message : String(e)}`);
              }
              // Continue — handoff still succeeds
            }
          }
          return 1;
        } finally {
          persister.stop();
        }

        if (handoffResult.kind === 'pr-refused') {
          printErr(
            `engineer handoff: publication refused (${handoffResult.reason}); ` +
              `worktree kept for inspection at "${worktree}".`,
          );
          return 1;
        }

        const alreadyDelivered = handoffResult.kind === 'pr-opened' && handoffResult.alreadyDelivered === true;

        // The PR opened (or was skipped on no-remote) — the cycle succeeded, so remove
        // the per-idea worktree (FR-5). The spec/<slug> branch + commit persist; a
        // removal failure is REPORTED, never swallowed (FR-5 negative).
        if (!alreadyDelivered) {
          try {
            await removeEngineerWorktree(target.canonicalPath, worktree);
          } catch (err: unknown) {
            printErr(
              `⚠ Spec delivered, but the per-idea worktree "${worktree}" could not be removed: ` +
                `${err instanceof Error ? err.message : String(err)}. Remove it manually.`,
            );
          }
        }

        if (handoffResult.kind === 'pr-opened') {
          // Intake write-back (FR-36): a real spec PR was opened — comment its URL,
          // apply `engineer:handled`, and advance the ledger to `done`. Advisory —
          // a gh failure never reverts a delivered PR. Only on a PR (not local-commit,
          // which has no URL to report).
          if (sourceRef && !alreadyDelivered) {
            const engDir = engineerDir ?? resolveEngineerDir({});
            const { ledger, adapter } = buildIntake({
              engineerDir: engDir,
              registryPath,
              gh,
              printErr,
              resolveActor: opts.intakeResolveActor,
              events: opts.events,
              operatorSession: true,
            });
            await reportDone(
              { source: GITHUB_ISSUES_SOURCE, sourceRef, port: adapter, ledger },
              handoffResult.url,
              branch,
            );
          }
          print(JSON.stringify({ kind: 'pr-opened', url: handoffResult.url }));
        } else {
          // pr-skipped — record authored key manually (openSpecPr already records on skip).
          // Task 9: Also record branch evidence in the ledger if sourceRef is present.
          if (sourceRef) {
            try {
              const engDir = engineerDir ?? resolveEngineerDir({});
              const ledger = createLedger(join(engDir, 'ledger.json'));
              const entry = await ledger.get(GITHUB_ISSUES_SOURCE, sourceRef);
              if (entry) {
                await ledger.transition(GITHUB_ISSUES_SOURCE, sourceRef, entry.status, {
                  branch,
                  ...(entry.prUrl ? { prUrl: entry.prUrl } : {}),
                });
              }
            } catch (e: unknown) {
              if (e instanceof CorruptLedgerError) {
                throw e;
              } else {
                printErr(`Failed to record branch evidence: ${e instanceof Error ? e.message : String(e)}`);
              }
              // Continue — handoff still succeeds
            }
          }

          print(
            JSON.stringify({
              kind: 'local-commit',
              branch,
              repoPath: target.canonicalPath,
              reason: (handoffResult as { kind: 'pr-skipped'; reason: string }).reason,
            }),
          );
        }

        // Fire-and-forget ensureRunning. NEVER blocks on failure — but never silent:
        // the ADR-014 launch path hosts the daemon in a tmux session, so a tmux-less
        // host throws TmuxNotInstalledError here. Swallowing it would author the spec
        // while launching no daemon (specs pile up unbuilt with no signal). Surface
        // the reason on stderr; the handoff still succeeds.
        if (!alreadyDelivered) {
          try {
            const launchFn = opts.ensureRunningLaunch;
            if (launchFn) {
              await Promise.resolve(launchFn(target.canonicalPath));
            } else {
              await ensureRunning(target.canonicalPath, {
                ...opts.ensureRunningOpts,
                onReclaim: (message) => printErr(message),
              });
            }
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            printErr(`⚠ Spec authored, but the build daemon was not started for "${target.name}": ${reason}`);
          }
        }

        return 0;
      }

      // ── poll ────────────────────────────────────────────────────────────────────
      // `ai-conductor engineer poll`: poll the github-issues source across registered
      // repos and enqueue new envelopes into the durable inbox. NO routing, NO
      // processing, NO setInterval/detached spawn — a single synchronous sweep. The
      // ledger dedups, so a double-poll enqueues nothing new.
      case 'poll': {
        const engDir = engineerDir ?? resolveEngineerDir({});
        const { queue, adapter } = buildIntake({
          engineerDir: engDir,
          registryPath,
          gh,
          printErr,
          events: opts.events,
        });

        const envelopes = await adapter.poll();
        for (const e of envelopes) {
          await queue.enqueue(e);
        }
        print(
          JSON.stringify({ kind: 'poll', enqueued: envelopes.length, sourceRefs: envelopes.map((e) => e.sourceRef) }),
        );
        return 0;
      }

      // ── claim ─────────────────────────────────────────────────────────────────
      // `ai-conductor compose claim`: atomically dequeue the oldest pending idea so the
      // /composer skill can route it. claim+ack removes it from the inbox (the ledger
      // is the durable record); the ledger advances to `claimed`. On an empty inbox,
      // reports {empty:true} — the skill then falls back to a CLI idea arg or chat.
      //
      // The file queue is wrapped with createDeliveryGuardedQueue (Task 8, TR-1) to detect
      // and heal stale entries (duplicate envelopes, delivered PRs) transparently.
      case 'claim': {
        const engDir = engineerDir ?? resolveEngineerDir({});
        const { ledger, queue: productionQueue } = buildIntake({
          engineerDir: engDir,
          registryPath,
          gh,
          printErr,
          events: opts.events,
        });
        const queue: IntakeQueue = opts.intakeFileQueue ?? productionQueue;

        // Resolve the project-level config (`.ai-conductor/config.yml` at cwd) so an
        // operator's `stale_claim_window_hours` override reaches the reap pass below —
        // same load path as index.ts's top-level `loadConfig(projectRoot)`. Best-effort:
        // an absent/invalid config falls back to resolveStaleClaimWindowMs's default.
        const claimConfigResult = await loadConfig(process.cwd());
        const claimConfig = claimConfigResult.ok ? claimConfigResult.config : undefined;

        try {
          return await withIntakeClaimLease(
            engDir,
            async () => {
              const reconciliation = await reconcileStrandedClaims({ queue, ledger });
              if (reconciliation.released.length > 0) {
                printErr(`released ${reconciliation.released.length} stranded intake claim(s)`);
              }

              // Wrap the queue with the delivery guard decorator (Task 8: integration point).
              // The guard is transparent to claimUnblocked; it only filters/heals problematic
              // candidates via ledger + gh state checks.
              const guardedQueue = createDeliveryGuardedQueue(queue, ledger, {
                gh,
                logger: { info: (msg) => printErr(msg) },
                config: claimConfig,
                resolveOwner:
                  opts.intakeResolveActor ??
                  (async () => resolveDaemonOwner(await readMachineOwnerConfig(), gh, process.cwd())),
                findCrossReferencedDraft: async (sourceRef) => {
                  const parsedRef = parseSourceRef(sourceRef);
                  const repository = parsedRef && splitOwnerRepo(parsedRef.repo);
                  if (!parsedRef || !repository) return undefined;
                  // GitHub's crossReferencedBy connection is the source of truth: PR
                  // title/body text is neither complete nor safe to parse as routing state.
                  const query =
                    'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){timelineItems(first:100,itemTypes:[CROSS_REFERENCED_EVENT]){nodes{... on CrossReferencedEvent{source{... on PullRequest{url headRefName state isDraft}}}}}}}}';
                  const stdout = await runTrackerGraphqlRead(gh, process.cwd(), {
                    query,
                    variables: { owner: repository.owner, repo: repository.repo, number: Number(parsedRef.issue) },
                  });
                  const nodes = (JSON.parse(stdout || '{}') as any).data?.repository?.issue?.timelineItems?.nodes ?? [];
                  const pr = nodes
                    .map((node: any) => node?.source)
                    .find(
                      (value: any) =>
                        value?.state === 'OPEN' &&
                        value?.isDraft === true &&
                        typeof value?.headRefName === 'string' &&
                        value.headRefName.startsWith('spec/'),
                    );
                  return pr ? { branch: pr.headRefName, url: pr.url } : undefined;
                },
              });

              // Fresh resolver per claim call — createBlockerResolver()'s memo is scoped
              // to a single walk, so reusing one across calls would leak stale verdicts
              // (see daemon-backlog.ts:210-221 for the same rule on the daemon side).
              const source = createOrderingSource({
                run: (args) => gh(args, { cwd: process.cwd() }),
                cwd: process.cwd(),
                events: opts.events,
              });
              const resolver = createBlockerResolver({ source });
              // Claim-time label read — no cache: a relabel between claims must be
              // honored on the very next claim (TR-1 happy 3). A throwing reader is
              // handled inside claimUnblocked (falls back to drain order, warns once
              // via `log`) — never caught here.
              const outcome = await claimUnblocked({
                queue: guardedQueue as unknown as DependencyClaimQueue,
                resolveDependency: (sourceRef) => resolver.resolve(sourceRef ?? ''),
                resolveBands: (refs) => resolveClaimBands(source, refs),
                log: (...args: unknown[]) => printErr(args.map((a) => String(a)).join(' ')),
              });

              if (outcome.kind === 'empty') {
                print(JSON.stringify({ kind: 'claim', empty: true }));
                return 0;
              }
              if (outcome.kind === 'all-blocked') {
                print(
                  JSON.stringify({
                    kind: 'claim',
                    allBlocked: true,
                    entries: outcome.entries.map(({ envelope: e, verdict }) => {
                      const entryEnvelope = e as unknown as Envelope;
                      return {
                        text: entryEnvelope.text,
                        source: entryEnvelope.source,
                        sourceRef: entryEnvelope.sourceRef,
                        verdict,
                      };
                    }),
                  }),
                );
                return 0;
              }

              // claimUnblocked's ClaimableEnvelope is a structural subset of the real
              // Envelope produced by the file queue — narrow back to the concrete type
              // for ack()/ledger.transition() below.
              const envelope = outcome.envelope as unknown as Envelope;
              // Remove from the inbox now that we own it — the ledger carries lifecycle from here.
              await queue.ack(envelope);
              try {
                await ledger.transition(envelope.source, envelope.sourceRef, 'claimed');
              } catch (error: unknown) {
                if (error instanceof CorruptLedgerError) throw error;
                // Entry may be absent for a non-recording source — advisory transition.
              }
              // FR-13: persist a claim record so `engineer worktree --source-ref` can later
              // resolve the Desired-outcome body without the skill ever passing --body itself.
              await persistClaimRecord(engDir, envelope.sourceRef, envelope.text, envelope.inbound);
              print(
                JSON.stringify({
                  kind: 'claim',
                  text: envelope.text,
                  body: envelope.text,
                  source: envelope.source,
                  sourceRef: envelope.sourceRef,
                  inbound: envelope.inbound,
                }),
              );
              return 0;
            },
            { waitTimeoutMs: opts.intakeClaimLeaseWaitMs ?? INTAKE_CLAIM_LEASE_WAIT_MS },
          );
        } catch (error: unknown) {
          if (error instanceof CorruptLedgerError) return reportCorruptLedger(error);
          printErr(`engineer claim: ${error instanceof Error ? error.message : String(error)}`);
          return 1;
        }
      }

      // ── forget ──────────────────────────────────────────────────────────────────
      // `ai-conductor engineer forget <sourceRef>`: drop the ledger entry so the issue
      // is re-capturable, and strip the `engineer:handled` label so poll sees it again.
      // An absent ref is reported (found:false) and is NOT an error.
      case 'forget': {
        const { sourceRef } = dispatch;
        const attached = (opts.isAttachedTerminal ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY)))();
        const confirmation =
          opts.githubOperationConfirmation ?? createTerminalGithubOperationConfirmation({ isTerminal: () => attached });
        const engDir = engineerDir ?? resolveEngineerDir({});
        const ledger = createLedger(join(engDir, 'ledger.json'));
        const resolveIssue = async (
          parsedForget: NonNullable<ReturnType<typeof parseSourceRef>>,
          resolvedBy: string,
        ): Promise<boolean> => {
          const tracker = createGithubTrackerClient(gh, {
            intake: createGithubIntakeAuthorization({
              gh,
              cwd: process.cwd(),
              resolveActor: opts.intakeResolveActor,
              confirmation,
              operatorSession: true,
            }),
            events: opts.events,
          });
          try {
            await tracker.commentOnIntakeIssue(
              parsedForget.repo,
              Number(parsedForget.issue),
              `Resolved by ${resolvedBy}`,
              process.cwd(),
            );
          } catch (err: unknown) {
            printErr(
              `engineer forget: failed to comment on ${sourceRef}: ${err instanceof Error ? err.message : String(err)}; ` +
                `ledger entry retained.${forgetAuthorizationRefusalExplanation(err, attached)}`,
            );
            return false;
          }
          try {
            await tracker.closeIntakeIssue(parsedForget.repo, String(parsedForget.issue), process.cwd());
          } catch (err: unknown) {
            printErr(
              `engineer forget: failed to close ${sourceRef}: ${err instanceof Error ? err.message : String(err)}; ` +
                `close the issue by hand, then rerun \`engineer forget ${sourceRef}\` without --resolved-by.` +
                forgetAuthorizationRefusalExplanation(err, attached),
            );
            return false;
          }
          return true;
        };

        const entry = await ledger.get(GITHUB_ISSUES_SOURCE, sourceRef);
        if (!entry) {
          if (!dispatch.resolvedBy) {
            print(JSON.stringify({ kind: 'forget', sourceRef, found: false }));
            return 0;
          }

          const parsedForget = parseSourceRef(sourceRef);
          if (!parsedForget) {
            printErr(
              `engineer forget: cannot record resolution for ${sourceRef}: it is not a GitHub issue reference; ` +
                'rerun without --resolved-by to remove only the source label.',
            );
            return 1;
          }

          if (!(await resolveIssue(parsedForget, dispatch.resolvedBy))) return 1;
          print(
            JSON.stringify({
              kind: 'forget',
              sourceRef,
              found: false,
              removed: false,
              closed: true,
              resolvedBy: dispatch.resolvedBy,
            }),
          );
          return 0;
        }

        const parsedForget = parseSourceRef(sourceRef);
        const closed = Boolean(dispatch.resolvedBy && parsedForget);
        if (dispatch.resolvedBy && !parsedForget) {
          printErr(
            `engineer forget: cannot record resolution for ${sourceRef}: it is not a GitHub issue reference; ` +
              'rerun without --resolved-by to remove only the source label.',
          );
          return 1;
        }
        if (dispatch.resolvedBy && parsedForget) {
          if (!(await resolveIssue(parsedForget, dispatch.resolvedBy))) return 1;
        }

        await ledger.forget(GITHUB_ISSUES_SOURCE, sourceRef);

        // Best-effort label strip; a gh failure must not fail `forget` (the ledger
        // entry is already gone, which is the authoritative dedup state).
        if (parsedForget) {
          try {
            const tracker = createGithubTrackerClient(gh, {
              intake: createGithubIntakeAuthorization({
                gh,
                cwd: process.cwd(),
                resolveActor: opts.intakeResolveActor,
                confirmation,
                operatorSession: true,
              }),
              events: opts.events,
            });
            await tracker.removeIntakeIssueLabel(
              parsedForget.repo,
              Number(parsedForget.issue),
              HANDLED_LABEL,
              process.cwd(),
            );
          } catch (err: unknown) {
            printErr(
              `engineer forget: label strip failed for ${sourceRef}: ${err instanceof Error ? err.message : String(err)}` +
                forgetAuthorizationRefusalExplanation(err, attached),
            );
          }
        }

        print(
          JSON.stringify({
            kind: 'forget',
            sourceRef,
            found: true,
            removed: true,
            closed,
            ...(closed ? { resolvedBy: dispatch.resolvedBy } : {}),
          }),
        );
        return 0;
      }

      // ── unclaim ─────────────────────────────────────────────────────────────
      // `ai-conductor engineer unclaim <sourceRef>` — single-idea recovery (FR-5):
      // requeue a claimed ledger entry back to pending, preserving capturedAt.
      // An absent ref is reported (found:false) and is NOT an error (Story 5, FR-7).
      // A non-claimed (terminal) or already PR-delivered entry refuses and directs
      // the operator to resolve/forget instead (Story 4, FR-6) — also NOT an error.
      case 'unclaim': {
        const { sourceRef } = dispatch;
        const engDir = engineerDir ?? resolveEngineerDir({});
        const ledger = createLedger(join(engDir, 'ledger.json'));

        const entry = await ledger.get(GITHUB_ISSUES_SOURCE, sourceRef);
        if (!entry) {
          print(JSON.stringify({ kind: 'unclaim', sourceRef, found: false }));
          return 0;
        }

        if (entry.status !== 'claimed' || entry.prUrl) {
          const reason = entry.prUrl
            ? 'entry already has an associated PR — use `engineer resolve` or `engineer forget` instead'
            : `entry is "${entry.status}", not "claimed" — use \`engineer resolve\` or \`engineer forget\` instead`;
          print(
            JSON.stringify({
              kind: 'unclaim',
              sourceRef,
              found: true,
              acted: false,
              status: entry.status,
              reason,
            }),
          );
          return 0;
        }

        const { acted } = await ledger.requeueClaimed(GITHUB_ISSUES_SOURCE, sourceRef);
        if (acted) {
          await enqueueRecoveredEnvelope(createFileQueue(join(engDir, 'inbox')), entry);
        }

        print(JSON.stringify({ kind: 'unclaim', sourceRef, found: true, acted }));
        return 0;
      }

      // ── requeue ───────────────────────────────────────────────────────────────
      // `ai-conductor engineer requeue --stale [--older-than <dur>]` — bulk recovery
      // of the whole stranded claimed class (Story 6, FR-8). Before requeueing each
      // eligible entry, probe its GitHub issue liveness (Story 7, FR-9): closed →
      // forget (drop); open → requeueClaimed. A liveness read that errors, returns
      // unknown, or can't be attempted (unparseable sourceRef) NEVER forgets
      // (fail-safe, Story 7 negative) — the error is surfaced per-entry and the
      // batch continues for the rest of the run.
      case 'requeue': {
        const engDir = engineerDir ?? resolveEngineerDir({});
        const ledger = createLedger(join(engDir, 'ledger.json'));
        const queue = createFileQueue(join(engDir, 'inbox'));

        // Same project-level config load as the `claim` case, so an operator's
        // `stale_claim_window_hours` override also governs the bulk requeue default
        // (an explicit `--older-than` still takes precedence per-invocation).
        const requeueConfigResult = await loadConfig(process.cwd());
        const requeueConfig = requeueConfigResult.ok ? requeueConfigResult.config : undefined;

        const parsedOlderThan = parseDurationMs(dispatch.olderThan);
        if (dispatch.olderThan !== undefined && parsedOlderThan === null) {
          printErr(
            `engineer requeue: invalid --older-than "${dispatch.olderThan}" (expected a non-negative duration such as 30m, 24h, or 2d)`,
          );
          return 1;
        }
        const windowMs = parsedOlderThan ?? resolveStaleClaimWindowMs(requeueConfig);
        const now = Date.now();

        const entries = await ledger.list();
        const requeued: string[] = [];
        const dropped: string[] = [];
        const errors: Array<{ sourceRef: string; error: string }> = [];

        for (const entry of entries) {
          if (!isStaleClaim(entry, now, windowMs)) continue;

          const parsed = parseSourceRef(entry.sourceRef);
          if (!parsed) {
            errors.push({
              sourceRef: entry.sourceRef,
              error: `unparseable sourceRef "${entry.sourceRef}" — cannot confirm issue liveness`,
            });
            continue;
          }

          let issueState: 'open' | 'closed' | 'unknown';
          try {
            issueState = await getIssueState(gh, parsed.repo, parsed.issue);
          } catch (err: unknown) {
            errors.push({
              sourceRef: entry.sourceRef,
              error: err instanceof Error ? err.message : String(err),
            });
            continue;
          }

          if (issueState === 'unknown') {
            // Fail-safe (Story 7 negative): never forget on an unconfirmed-closed
            // signal — surface the error and continue with the rest of the batch.
            errors.push({
              sourceRef: entry.sourceRef,
              error: 'issue liveness state unknown — not forgotten (fail-safe)',
            });
            continue;
          }

          if (issueState === 'closed') {
            await ledger.forget(entry.source, entry.sourceRef);
            dropped.push(entry.sourceRef);
            continue;
          }

          const { acted } = await ledger.requeueClaimed(entry.source, entry.sourceRef);
          if (acted) {
            await enqueueRecoveredEnvelope(queue, entry, now);
            requeued.push(entry.sourceRef);
          }
        }

        print(
          JSON.stringify({
            kind: 'requeue',
            requeued,
            dropped,
            errors,
            count: requeued.length,
          }),
        );
        return 0;
      }

      // ── resolve ─────────────────────────────────────────────────────────────
      // `ai-conductor engineer resolve <sourceRef> --pr-url <url> [--branch <b>]`:
      // mark a claimed entry as delivered when write-back fails (recovery from the
      // stranded state where the spec was authored/handed off but not recorded as done).
      // If entry doesn't exist: return {kind:'resolve', found:false} exit 0 (soft failure).
      // If entry exists: transition to 'done' with prUrl + optional branch override.
      // Branch is optional; if not provided, preserve existing entry.meta.branch.
      // Output: {kind:'resolve', sourceRef, priorStatus, prUrl, branch} for operator verification.
      // Exit code always 0 (resolve is advisory, never a hard failure).
      case 'resolve': {
        const { sourceRef, prUrl, branch: newBranch } = dispatch;

        // Validate --pr-url format: must be http(s)://
        if (!prUrl.match(/^https?:\/\//)) {
          printErr(`resolve: invalid --pr-url "${prUrl}" (must be http(s)://…)`);
          return 1;
        }

        const engDir = engineerDir ?? resolveEngineerDir({});
        const ledger = createLedger(join(engDir, 'ledger.json'));

        // Attempt to get the entry; if absent, return found:false (soft failure).
        const entry = await ledger.get(GITHUB_ISSUES_SOURCE, sourceRef);
        if (!entry) {
          print(JSON.stringify({ kind: 'resolve', sourceRef, found: false }));
          return 0;
        }

        // Entry exists: prepare the transition.
        // Preserve existing branch unless --branch provided.
        const priorStatus = entry.status;
        const existingBranch = entry.branch ?? '';
        const branch = newBranch !== undefined ? newBranch : existingBranch;

        // Transition the entry to 'done' with prUrl + branch evidence.
        await ledger.transition(GITHUB_ISSUES_SOURCE, sourceRef, 'done', { prUrl, branch });

        // Output: all 4 fields for operator verification.
        print(
          JSON.stringify({
            kind: 'resolve',
            sourceRef,
            priorStatus,
            prUrl,
            branch,
          }),
        );

        return 0;
      }

      // ── migrate-issue-deps ────────────────────────────────────────────────────
      // `ai-conductor engineer migrate-issue-deps [--confirm]`: one-time prose→link
      // migration over the current repo's open issues. Scans, classifies prose
      // into deterministic edges + manual-review items, prints the full proposal,
      // and only WRITES anything when `--confirm` is passed — a bare run is a
      // pure dry-run (GET-checks only, zero POSTs; see createDependencyLinks).
      case 'migrate-issue-deps': {
        const cwd = process.cwd();
        let nameWithOwner: string;
        try {
          const stdout = await runTrackerAmbientRead(gh, cwd, 'ambient.repository.read', [
            'repo',
            'view',
            '--json',
            'nameWithOwner',
          ]);
          nameWithOwner = String((JSON.parse(stdout || '{}') as { nameWithOwner?: unknown }).nameWithOwner ?? '');
        } catch (err: unknown) {
          printErr(
            `engineer migrate-issue-deps: could not resolve repo (${err instanceof Error ? err.message : String(err)})`,
          );
          return 1;
        }
        if (!nameWithOwner) {
          printErr('engineer migrate-issue-deps: could not resolve repo (no nameWithOwner)');
          return 1;
        }

        let issues: Array<{ number: number; body: string }>;
        try {
          const stdout = await runTrackerRepositoryRead(
            gh,
            cwd,
            'repository.read',
            nameWithOwner,
            { kind: 'repository' },
            ['issue', 'list', '--state', 'open', '--json', 'number,body', '--limit', '500', '-R', nameWithOwner],
          );
          issues = JSON.parse(stdout || '[]') as Array<{ number: number; body: string }>;
        } catch (err: unknown) {
          printErr(
            `engineer migrate-issue-deps: could not list issues (${err instanceof Error ? err.message : String(err)})`,
          );
          return 1;
        }

        // Delegate to runMigration with formatted issues and confirmation callback
        const formattedIssues = issues.map((issue) => ({
          ref: `${nameWithOwner}#${issue.number}`,
          body: issue.body ?? '',
        }));

        // Each source issue is authorized independently through the intake
        // assignment seam; reading a dependency conveys no write authority.
        const resolveActor =
          opts.intakeResolveActor ?? (async () => resolveDaemonOwner(await readMachineOwnerConfig(), gh, cwd));
        let actor = 'unresolved';
        try {
          const identity = await resolveActor();
          if (identity.resolved) actor = identity.id;
        } catch {
          // The guarded seam remains authoritative and will refuse the write.
        }
        const operations = createGuardedGithubOperationRunner(gh, {
          cwd,
          intake: createGithubIntakeAuthorization({ gh, cwd, resolveActor }),
          events: opts.events,
        });
        const result = await runMigration({
          gh,
          operations,
          actor,
          issues: formattedIssues,
          confirm: async () => Promise.resolve(dispatch.confirm),
        });

        // Print the proposal (proposed edges + manual review items)
        print(`migrate-issue-deps: proposal over ${nameWithOwner} (${issues.length} open issue(s))`);
        for (const proposed of result.proposed) {
          print(`  ${proposed.issue} blocked_by ${proposed.blockedBy}  [${proposed.kind}]`);
        }
        if (result.manualReview.length > 0) {
          print(`  ${result.manualReview.length} item(s) need manual review (not auto-proposed):`);
          for (const item of result.manualReview) {
            print(`    ${item.issue} — ${item.reason}: ${item.excerpt}`);
          }
        }

        // If not confirmed, print dry-run message and return
        if (!dispatch.confirm) {
          print('Dry run — no links written. Re-run with --confirm to apply.');
          return 0;
        }

        // Print the results (created + already-present)
        const created = result.created.length;
        const alreadyPresent = result.alreadyPresent.length;
        print(`migrate-issue-deps: ${created} link(s) created, ${alreadyPresent} already present.`);
        return 0;
      }
    }
  } catch (error: unknown) {
    if (error instanceof CorruptLedgerError) return reportCorruptLedger(error);
    throw error;
  }
}
