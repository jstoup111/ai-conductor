import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeIntakeMarker } from './intake-marker.js';
import { parseTrack } from '../artifacts.js';
import {
  RUN_RECORD_SCHEMA_VERSION,
  RUN_STEP_ORDER,
  digestArtifact,
  parseRunRecord,
  recordAcceptance,
  recordDraft,
  serializeRunRecord,
  stepForArtifactPath,
  type RunRecord,
  type RunStepId,
  type StepNotes,
} from './run-record.js';
import type { OwnerResolution } from '../owner-gate/identity.js';
import type { Track } from '../../types/steps.js';
import { withDaemonCoAuthorTrailer } from '../bot-co-author.js';
import { renderRunBlock, upsertRunBlock } from './run-pr-block.js';

export interface CheckpointGitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** A deliberately narrow local-git seam: checkpoints never publish remotely. */
export type CheckpointGitRunner = (args: readonly string[]) => Promise<CheckpointGitResult>;

export interface CheckpointFileSystem {
  readFile(path: string): Promise<string>;
  writeFile(path: string, contents: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

export interface CheckpointRequest {
  readonly worktree: string;
  readonly step: string;
  readonly state: 'accepted' | 'draft';
  readonly notesFile?: string;
}

export interface CheckpointDeps {
  readonly git: CheckpointGitRunner;
  readonly resolveOwner: () => Promise<OwnerResolution>;
  readonly fs?: CheckpointFileSystem;
  readonly writeMarker?: (worktree: string, slug: string, owner: string) => Promise<void>;
  readonly emit: (event: {
    type: 'composer_run_checkpointed';
    slug: string;
    step: string;
    state: 'accepted' | 'draft';
    published: boolean;
    provider: string;
    actor: string;
  }) => Promise<void>;
  readonly now?: () => string;
  readonly provider?: string;
  /** A resumed foreign-owned run is durable locally until an explicit take-over. */
  readonly localOnly?: boolean;
  /** The committed owner retained by a local-only resumed run. */
  readonly localOnlyOwner?: string;
  /** The spec branch's `.docs` change set; lets `--accept` see artifacts an earlier checkpoint committed. */
  readonly changeSet?: () => Promise<readonly string[]>;
  /** Intake identity is staged before the owner marker is first committed. */
  readonly sourceRef?: string;
  /** Guarded publication seam. Keeping transport outside record mutation makes retries idempotent. */
  readonly publication?: {
    push(branch: string): Promise<void>;
    findOpenPullRequest(branch: string): Promise<{ url: string; body: string } | undefined>;
    createDraftPullRequest(input: {
      branch: string;
      base: string;
      title: string;
      body: string;
      draft: true;
    }): Promise<{ url: string; body: string }>;
    editPullRequest?(input: { url: string; body: string }): Promise<void>;
    /** Called only after a branch has a durable draft PR. */
    published?(input: { slug: string; branch: string; prUrl: string }): Promise<void>;
    defaultBase?: string;
    resolveDefaultBase?(): Promise<string>;
  };
}

export interface CheckpointResult {
  readonly slug: string;
  readonly state: 'accepted' | 'draft';
  readonly committed: boolean;
  readonly published: boolean;
  readonly prUrl?: string;
  /** Presentation refresh failures never invalidate the durable checkpoint. */
  readonly warnings?: readonly string[];
}

/** A remote publication failure after the branch push, split at draft confirmation. */
export type CheckpointPublicationFailure =
  | { readonly operation: 'draft lookup' | 'default base resolution' | 'draft creation'; readonly prUrl?: never }
  | { readonly operation: 'delivery recording' | 'checkpoint event'; readonly prUrl: string };

/** A publication passed the branch push but did not complete a later remote step. */
export class CheckpointPublicationError extends Error {
  readonly afterPush = true;

  constructor(
    readonly branch: string,
    readonly failure: CheckpointPublicationFailure,
    override readonly cause: string,
  ) {
    const { operation, prUrl } = failure;
    super(
      `compose checkpoint: branch ${branch} was pushed, but ${operation} failed: ${cause}. ` +
        `${
          operation === 'delivery recording' || operation === 'checkpoint event'
            ? 'Draft publication completed, but the follow-up delivery record did not complete.'
            : 'Draft creation or refresh did not complete.'
        }` +
        (prUrl ? ` Confirmed draft URL: ${prUrl}.` : ''),
    );
    this.name = 'CheckpointPublicationError';
  }

  get operation(): CheckpointPublicationFailure['operation'] {
    return this.failure.operation;
  }

  get prUrl(): string | undefined {
    return this.failure.prUrl;
  }
}

/** The branch push did not complete, so no remote save was confirmed. */
export class CheckpointPushError extends Error {
  readonly afterPush = false;

  constructor(message: string) {
    super(message);
    this.name = 'CheckpointPushError';
  }
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function publishCheckpoint(
  slug: string,
  worktree: string,
  state: CheckpointRequest['state'],
  record: RunRecord,
  deps: CheckpointDeps,
  event: {
    type: 'composer_run_checkpointed';
    slug: string;
    step: string;
    state: 'accepted' | 'draft';
    published: boolean;
    provider: string;
    actor: string;
  },
): Promise<CheckpointResult> {
  const publication = deps.publication;
  if (!publication) {
    await deps.emit(event);
    return { slug, state, committed: false, published: false };
  }
  const branch = `spec/${slug}`;
  try {
    await publication.push(branch);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/non-fast-forward|fetch first|rejected/i.test(detail)) {
      throw new CheckpointPushError(
        `compose checkpoint: checkpoint was not saved remotely (it is saved locally): ${detail}. Reconcile with compose resume ${branch}.`,
      );
    }
    const flag = state === 'accepted' ? '--accept' : '--draft';
    throw new CheckpointPushError(
      `compose checkpoint: checkpoint was not saved remotely (it is saved locally): ${detail}. Retry publication with compose checkpoint --worktree ${worktree} --step ${event.step} ${flag}`,
    );
  }
  let pr: { url: string; body: string } | undefined;
  try {
    pr = await publication.findOpenPullRequest(branch);
  } catch (error) {
    throw new CheckpointPublicationError(branch, { operation: 'draft lookup' }, errorDetail(error));
  }
  const warnings: string[] = [];
  const block = renderRunBlock(record);
  if (!pr) {
    let sourceRef: string | undefined;
    try {
      const marker = await (deps.fs ?? defaultFs).readFile(join(worktree, '.docs', 'intake', `${slug}.md`));
      sourceRef = /^Source-Ref:\s*(.+)$/m.exec(marker)?.[1]?.trim();
    } catch {
      /* hand-authored runs have no intake marker */
    }
    sourceRef ??= record.sourceRef;
    const metadata = '## Release metadata\n\nRelease-Disposition: no-note';
    const refs = sourceRef ? `\n\nRefs ${sourceRef}` : '';
    let base: string;
    try {
      base = (await publication.resolveDefaultBase?.()) ?? publication.defaultBase ?? 'main';
    } catch (error) {
      throw new CheckpointPublicationError(branch, { operation: 'default base resolution' }, errorDetail(error));
    }
    try {
      pr = await publication.createDraftPullRequest({
        branch,
        base,
        title: `DECIDE: ${slug}`,
        body: `${metadata}${refs}\n\n${upsertRunBlock('', block)}`,
        draft: true,
      });
    } catch (error) {
      throw new CheckpointPublicationError(branch, { operation: 'draft creation' }, errorDetail(error));
    }
  } else if (publication.editPullRequest) {
    try {
      await publication.editPullRequest({ url: pr.url, body: upsertRunBlock(pr.body, block) });
    } catch (error) {
      // A presentation failure never invalidates the durable commit/push.  The
      // next checkpoint deliberately retries this edit even when it is clean.
      warnings.push(
        `Composer PR run block refresh for ${branch} failed: ${errorDetail(error)}. The checkpoint is saved and will retry on the next checkpoint.`,
      );
    }
  }
  try {
    await publication.published?.({ slug, branch, prUrl: pr.url });
  } catch (error) {
    throw new CheckpointPublicationError(
      branch,
      { operation: 'delivery recording', prUrl: pr.url },
      errorDetail(error),
    );
  }
  try {
    await deps.emit({ ...event, published: true });
  } catch (error) {
    throw new CheckpointPublicationError(branch, { operation: 'checkpoint event', prUrl: pr.url }, errorDetail(error));
  }
  return { slug, state, committed: false, published: true, prUrl: pr.url, ...(warnings.length ? { warnings } : {}) };
}

async function publishOrKeepCheckpointLocal(
  slug: string,
  worktree: string,
  state: CheckpointRequest['state'],
  record: RunRecord,
  deps: CheckpointDeps,
  event: {
    type: 'composer_run_checkpointed';
    slug: string;
    step: string;
    state: 'accepted' | 'draft';
    published: boolean;
    provider: string;
    actor: string;
  },
  committed: boolean,
): Promise<CheckpointResult> {
  if (deps.localOnly) {
    await deps.emit(event);
    const owner = deps.localOnlyOwner ? ` owned by ${deps.localOnlyOwner}` : '';
    return {
      slug,
      state,
      committed,
      published: false,
      warnings: [`Composer run${owner} stays local until interactive take-over.`],
    };
  }
  const published = await publishCheckpoint(slug, worktree, state, record, deps, event);
  return { ...published, committed };
}

const defaultFs: CheckpointFileSystem = {
  readFile: (path) => readFile(path, 'utf8'),
  writeFile: (path, contents) => writeFile(path, contents, 'utf8'),
  mkdir: async (path) => {
    await mkdir(path, { recursive: true });
  },
};

function emptyRecord(slug: string, track: Track): RunRecord {
  return {
    schemaVersion: RUN_RECORD_SCHEMA_VERSION,
    slug,
    track,
    steps: {},
    needsReconfirm: [],
    ownerHistory: [],
    notes: {},
  };
}

async function trackForCheckpoint(worktree: string, slug: string, fs: CheckpointFileSystem): Promise<Track> {
  let contents: string;
  try {
    contents = await fs.readFile(join(worktree, '.docs', 'track', `${slug}.md`));
  } catch (error) {
    if (isMissingArtifact(error)) {
      throw new Error('compose checkpoint: Explore track marker is required before saving a DECIDE checkpoint');
    }
    throw error;
  }
  // The track marker's established contract defaults absent metadata to
  // product. Persist that closed value so later routing never has to infer it
  // from prose decisions.
  return parseTrack(contents) ?? 'product';
}

function parseDirtyDocs(porcelain: string): string[] {
  const paths: string[] = [];
  const outsideDocs: string[] = [];
  for (const line of porcelain.split('\n')) {
    if (!line.trim()) continue;
    const path = line.slice(3).replace(/^"|"$/g, '');
    // Git's rename representation contains two paths; both must stay within docs.
    const candidates = path.split(' -> ').map((candidate) => candidate.trim());
    for (const candidate of candidates) {
      if (!candidate.startsWith('.docs/')) outsideDocs.push(candidate);
      else paths.push(candidate);
    }
  }
  if (outsideDocs.length > 0) {
    throw new Error(`compose checkpoint: refusing dirty paths outside .docs/: ${outsideDocs.join(', ')}`);
  }
  return [...new Set(paths)];
}

async function notesFor(request: CheckpointRequest, fs: CheckpointFileSystem): Promise<StepNotes> {
  if (!request.notesFile) return { decisions: [], openQuestions: [] };
  const serialized = await fs.readFile(request.notesFile);
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new Error('compose checkpoint: --notes-file must contain JSON');
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Array.isArray((value as StepNotes).decisions) ||
    !Array.isArray((value as StepNotes).openQuestions) ||
    (value as StepNotes).decisions.some((entry) => typeof entry !== 'string') ||
    (value as StepNotes).openQuestions.some((entry) => typeof entry !== 'string')
  )
    throw new Error('compose checkpoint: --notes-file must contain decisions and openQuestions string arrays');
  return value as StepNotes;
}

function requireStep(step: string): RunStepId {
  if (!(RUN_STEP_ORDER as readonly string[]).includes(step))
    throw new Error(`compose checkpoint: unknown DECIDE step "${step}"`);
  return step as RunStepId;
}

function isMissingArtifact(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function noEligibleArtifactError(worktree: string, step: RunStepId): Error {
  return new Error(
    `compose checkpoint: cannot accept ${step}: no eligible ${step} work was found and no approval was recorded. ` +
      `Save or restore the ${step} artifact, then retry compose checkpoint --worktree ${worktree} --step ${step} --accept.`,
  );
}

async function resolveSlug(git: CheckpointGitRunner): Promise<string> {
  const branch = await git(['branch', '--show-current']);
  const name = branch.stdout.trim();
  if (branch.exitCode !== 0 || !name.startsWith('spec/') || name.slice(5).length === 0) {
    throw new Error('compose checkpoint: worktree is not on a spec/<slug> branch');
  }
  return name.slice(5);
}

/**
 * Save a DECIDE boundary. A committed record remains local if guarded publication
 * fails, so a retry never re-accepts a step.
 */
export async function checkpointComposerRun(
  request: CheckpointRequest,
  deps: CheckpointDeps,
): Promise<CheckpointResult> {
  const step = requireStep(request.step);
  const fs = deps.fs ?? defaultFs;
  const owner = await deps.resolveOwner();
  if (!owner.resolved)
    throw new Error('compose checkpoint: machine identity is unresolved; configure spec_owner or authenticate with gh');

  const slug = await resolveSlug(deps.git);
  const status = await deps.git(['status', '--porcelain', '--untracked-files=all']);
  if (status.exitCode !== 0) throw new Error(`compose checkpoint: could not inspect worktree: ${status.stderr}`);
  const dirtyDocs = parseDirtyDocs(status.stdout);
  const provider = deps.provider?.trim() || 'unrecorded';
  const event = {
    type: 'composer_run_checkpointed' as const,
    slug,
    step,
    state: request.state,
    published: false,
    provider,
    actor: owner.id,
  };

  const recordPath = join(request.worktree, '.docs', 'composer-runs', `${slug}.json`);
  const track = await trackForCheckpoint(request.worktree, slug, fs);
  let record = emptyRecord(slug, track);
  let recordExists = true;
  try {
    record = parseRunRecord(await fs.readFile(recordPath));
  } catch (error) {
    recordExists = false;
    if (!isMissingArtifact(error)) throw error;
  }
  const savedStep = record.steps[step];
  const acceptingSavedDraft = request.state === 'accepted' && savedStep?.state === 'draft';
  // Draft paths are durable independently of HEAD. A later commit can move
  // HEAD before the operator explicitly accepts the saved draft.
  const savedDraftPaths = acceptingSavedDraft ? (savedStep.artifacts ?? []) : [];
  const reconfirming =
    request.state === 'accepted' && record.needsReconfirm.includes(step) && record.steps[step]?.state === 'accepted';
  const isStepArtifact = (path: string): boolean =>
    stepForArtifactPath(path) === step && path !== '.docs/coherence/.gitkeep' && !path.startsWith('.docs/plan-review/');
  // Every checkpoint commits all of `.docs`, so this step's artifacts may already
  // be committed and clean. Accept those whose digest is not yet recorded (#3799).
  const priorArtifacts =
    record.lastAcceptedArtifacts?.[step] ??
    (record.steps[step]?.state === 'accepted' ? record.steps[step].artifacts : []);
  // Historical snapshots can outlive a draft and must not authorize an
  // artifact from another DECIDE step.
  const eligiblePriorArtifacts = priorArtifacts.filter((artifact) => isStepArtifact(artifact.path));
  const recorded = new Map(eligiblePriorArtifacts.map((artifact) => [artifact.path, artifact.sha256]));
  // Draft checkpoints only save paths. They deliberately do not inspect the
  // artifacts or revise an established acceptance.
  const candidatePaths =
    request.state === 'accepted'
      ? new Set<string>(
          [
            // A clean retry still needs to verify the already-recorded approval before
            // it can enter the publication-only path.
            ...eligiblePriorArtifacts.map((artifact) => artifact.path),
            ...savedDraftPaths,
            ...dirtyDocs.filter(isStepArtifact),
            ...((await deps.changeSet?.()) ?? []).filter(isStepArtifact),
          ].filter(isStepArtifact),
        )
      : new Set<string>();
  const currentArtifacts = new Map<string, ReturnType<typeof digestArtifact>>();
  for (const path of candidatePaths) {
    try {
      const contents = await fs.readFile(join(request.worktree, path));
      currentArtifacts.set(path, digestArtifact(path, Buffer.from(contents)));
    } catch (error) {
      if (isMissingArtifact(error)) continue;
      throw new Error(
        `compose checkpoint: cannot accept ${step}: could not read current artifact ${path}. ` +
          `Restore the artifact and retry compose checkpoint --worktree ${request.worktree} --step ${step} --accept.`,
      );
    }
  }
  const committedPaths =
    request.state === 'accepted'
      ? [
          ...[...currentArtifacts.values()]
            .filter((artifact) => artifact.sha256 !== recorded.get(artifact.path))
            .map((artifact) => artifact.path),
          ...eligiblePriorArtifacts
            .filter((artifact) => !currentArtifacts.has(artifact.path))
            .map((artifact) => artifact.path),
        ]
      : dirtyDocs.filter(isStepArtifact);
  if (request.state === 'accepted' && step !== 'plan_review' && currentArtifacts.size === 0)
    throw noEligibleArtifactError(request.worktree, step);
  // A clean retry must still publish the previously committed checkpoint.  A
  // clean reconfirmation is the one exception: it changes the run record only.
  if (
    dirtyDocs.length === 0 &&
    savedDraftPaths.length === 0 &&
    committedPaths.length === 0 &&
    !reconfirming &&
    (request.state !== 'accepted' || savedStep?.state === 'accepted')
  ) {
    if (!recordExists) {
      await deps.emit(event);
      return { slug, state: request.state, committed: false, published: false };
    }
    return publishOrKeepCheckpointLocal(slug, request.worktree, request.state, record, deps, event, false);
  }
  const notes = await notesFor(request, fs);
  if (request.state === 'accepted') {
    record = recordAcceptance(record, {
      step,
      actor: owner.id,
      provider,
      at: (deps.now ?? (() => new Date().toISOString()))(),
      // The candidate set includes every prior approval, so this is a complete
      // current snapshot. Missing files are intentionally absent: retaining
      // their old digest makes the land gate see a phantom approval.
      artifacts: [...currentArtifacts.values()],
      ...notes,
    });
  } else {
    const draftArtifacts = dirtyDocs.filter(isStepArtifact);
    record = { ...recordDraft(record, step, draftArtifacts), notes: { ...record.notes, [step]: notes } };
  }

  const checkpointAt = (deps.now ?? (() => new Date().toISOString()))();
  record = {
    ...record,
    ...(step === 'explore' ? { track } : {}),
    ...(record.sourceRef || !deps.sourceRef ? {} : { sourceRef: deps.sourceRef }),
    lastCheckpoint: { actor: owner.id, provider, at: checkpointAt },
  };

  if (!deps.localOnly && !record.ownerHistory.some((entry) => entry.actor === owner.id)) {
    record = { ...record, ownerHistory: [...record.ownerHistory, { actor: owner.id, at: checkpointAt }] };
  }
  await fs.mkdir(join(request.worktree, '.docs', 'composer-runs'));
  await fs.writeFile(recordPath, serializeRunRecord(record));
  if (!deps.localOnly) {
    await (
      deps.writeMarker ??
      (async (worktree, markerSlug, markerOwner) => {
        await writeIntakeMarker(worktree, markerSlug, deps.sourceRef, markerOwner);
      })
    )(request.worktree, slug, owner.id);
  }

  const add = await deps.git(['add', '--', '.docs']);
  if (add.exitCode !== 0) throw new Error(`compose checkpoint: could not stage .docs: ${add.stderr}`);
  // Do not use `diff --quiet`: the production git adapter deliberately rejects
  // every non-zero exit, including its ordinary "changes exist" result.
  const staged = await deps.git(['diff', '--cached', '--name-only']);
  // `1` remains accepted for older injected test runners that model the old
  // quiet-diff convention; production's rejecting runner can only return zero.
  if (staged.exitCode !== 0 && staged.exitCode !== 1)
    throw new Error(`compose checkpoint: could not inspect staged changes: ${staged.stderr}`);
  const committed = staged.stdout.trim().length > 0 || staged.exitCode === 1;
  if (committed) {
    const commit = await deps.git(['commit', '-m', withDaemonCoAuthorTrailer(`composer checkpoint: ${slug} ${step}`)]);
    if (commit.exitCode !== 0) throw new Error(`compose checkpoint: local commit failed: ${commit.stderr}`);
  }
  return publishOrKeepCheckpointLocal(slug, request.worktree, request.state, record, deps, event, committed);
}
