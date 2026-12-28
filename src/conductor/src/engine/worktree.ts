import { mkdir, readdir, readFile, stat } from 'fs/promises';
import { join } from 'path';
import { execFile as execFileCb } from 'child_process';
import { promisify } from 'util';
import { makeProductionGh, runTrackerUrlRead } from './tracker-client.js';

export { isFeatureSlug } from '../execution/feature-slug.js';

const execFile = promisify(execFileCb);

/**
 * Serializes git worktree lifecycle mutations for one dispatcher. Git stores
 * every linked worktree's bookkeeping under the primary checkout's shared
 * `.git`, so concurrent add/remove/prune requests must not overlap.
 */
export class WorktreeLifecycleQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    // A rejected operation is reported to its caller but cannot poison later
    // lifecycle requests.
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * Run a git command in the given directory, returning stdout.
 */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFile('git', args, { cwd });
  return stdout.trim();
}

/**
 * Slugify a feature description into a URL-safe directory/branch name.
 *
 * Idempotent: truncation can leave a trailing hyphen, so a full-length slug
 * that already has that shape is returned unchanged rather than re-trimmed.
 */
export function slugify(name: string): string {
  if (name.length === 50 && /^[a-z0-9]+(?:-[a-z0-9]+)*-$/.test(name)) return name;
  return name
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/-$/g, '')
    .slice(0, 50);
}

export interface WorktreeInfo {
  name: string;
  path: string;
  branch: string;
  featureStatus?: string;
}

export class WorktreeManager {
  constructor(private projectRoot: string) {}

  async create(featureDesc: string): Promise<{ path: string; branch: string; reviewAdmissionCreation?: 'created' }> {
    const baseSlug = slugify(featureDesc);
    const worktreesDir = join(this.projectRoot, '.worktrees');

    await mkdir(worktreesDir, { recursive: true });

    // Check if worktree already exists for this slug
    let slug = baseSlug;
    let worktreePath = join(worktreesDir, slug);
    let branch = `feature/${slug}`;

    if (await this.dirExists(worktreePath)) {
      // Check if same branch — reuse
      try {
        const existingBranch = await git(worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD');
        if (existingBranch === branch) {
          return { path: worktreePath, branch };
        }
      } catch {
        // directory exists but isn't a valid worktree — fall through to collision handling
      }
      // Slug collision with different branch — append suffix
      let suffix = 2;
      while (await this.dirExists(join(worktreesDir, `${baseSlug}-${suffix}`))) {
        suffix++;
      }
      slug = `${baseSlug}-${suffix}`;
      worktreePath = join(worktreesDir, slug);
      branch = `feature/${slug}`;
    }

    await git(this.projectRoot, 'worktree', 'add', '-b', branch, worktreePath);

    // This is the only point at which creation is proven.  A directory that
    // happened to exist (or a failed add) must never mint first-use authority.
    return { path: worktreePath, branch, reviewAdmissionCreation: 'created' };
  }

  async cleanup(name: string): Promise<void> {
    const worktreePath = join(this.projectRoot, '.worktrees', name);
    const branch = `feature/${name}`;

    // Remove worktree (--force handles dirty worktrees)
    try {
      await git(this.projectRoot, 'worktree', 'remove', '--force', worktreePath);
    } catch {
      // If worktree remove fails (e.g., already removed), clean up manually
      const { rm } = await import('fs/promises');
      await rm(worktreePath, { recursive: true, force: true });
      // Reap only this failed cleanup's registration. `git worktree prune`
      // scans the entire shared git dir and is therefore unsafe here: another
      // slug may be racing through its own lifecycle.
      await removeStaleWorktreeRegistration(this.projectRoot, worktreePath);
    }

    // Delete the branch
    try {
      await git(this.projectRoot, 'branch', '-D', branch);
    } catch {
      // Branch may already be deleted — ignore
    }
  }

  private async dirExists(path: string): Promise<boolean> {
    try {
      const s = await stat(path);
      return s.isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * Check if a PR is merged and clean up the worktree if so.
   * Returns true if the worktree was cleaned up.
   */
  async cleanupIfMerged(name: string, prUrl: string, ghRunner?: (url: string) => Promise<string>): Promise<boolean> {
    const merged = await checkPrMerged(prUrl, ghRunner);
    if (merged) {
      await this.cleanup(name);
      return true;
    }
    return false;
  }

  async scan(): Promise<WorktreeInfo[]> {
    const worktreesDir = join(this.projectRoot, '.worktrees');
    let entries: string[];
    try {
      const dirents = await readdir(worktreesDir, { withFileTypes: true });
      entries = dirents.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return [];
    }

    const results: WorktreeInfo[] = [];
    for (const name of entries) {
      const wtPath = join(worktreesDir, name);
      const branch = `feature/${name}`;

      let featureStatus: string | undefined;
      let isCorrupt = false;
      try {
        const stateRaw = await readFile(join(wtPath, 'conduct-state.json'), 'utf-8');
        const state = JSON.parse(stateRaw);
        featureStatus = state.feature_status;
      } catch (err: any) {
        // If file doesn't exist, that's fine (no state yet)
        // If file exists but is corrupt (parse error), mark as corrupt
        if (err.code !== 'ENOENT') {
          isCorrupt = true;
        }
      }

      // Skip worktrees with corrupt state files
      if (isCorrupt) {
        continue;
      }

      if (featureStatus !== 'complete') {
        results.push({ name, path: wtPath, branch, featureStatus });
      }
    }

    return results;
  }
}

/**
 * Best-effort targeted cleanup for a worktree whose directory was already
 * removed. Unlike `git worktree prune`, this command names the one requested
 * worktree and cannot inspect or reap sibling registrations.
 */
async function removeStaleWorktreeRegistration(projectRoot: string, worktreePath: string): Promise<void> {
  try {
    await git(projectRoot, 'worktree', 'remove', '--force', worktreePath);
  } catch {
    // The entry may already have been removed by an earlier failed cleanup.
  }
}

/**
 * Check if a PR has been merged using `gh pr view`.
 * Accepts an optional runner for testability (avoids mocking child_process globally).
 */
export async function checkPrMerged(prUrl: string, ghRunner?: (url: string) => Promise<string>): Promise<boolean> {
  try {
    const runner = ghRunner ?? defaultGhRunner;
    const output = await runner(prUrl);
    const data = JSON.parse(output);
    return data.state === 'MERGED';
  } catch {
    return false;
  }
}

async function defaultGhRunner(prUrl: string): Promise<string> {
  return runTrackerUrlRead(makeProductionGh(), process.cwd(), 'pull-request', prUrl, [
    'pr',
    'view',
    prUrl,
    '--json',
    'state',
  ]);
}
