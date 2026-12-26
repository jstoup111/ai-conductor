// `conduct register` / `conduct create` command handlers (Phase 9.2, ADR-003).
//
// These are NON-INTERACTIVE: they run to completion and the caller exits with
// the returned code. They are the CLI face of the single-writer registry module
// (registry.ts) — all registry mutation goes through upsertProject.
//
// register [path] — validate the path is an existing git repo, derive the
//   record (name=basename, absolute path, redacted origin remote), upsert with
//   status `registered`. A bad path or a registry write failure is REPORTED via
//   a non-zero exit; the registry is left byte-unchanged on a validation reject.
//
// create <name> [--remote url] — no-clobber guard, then scaffold a skeleton
//   (git init + template CLAUDE.md + .gitignore) and upsert with status
//   `created`. A non-empty target writes NOTHING.

import { execa } from 'execa';
import { CLAUDE_DISPLAY_NAME } from '../execution/provider-catalog.js';
import { copyFile, mkdir, readFile, rm, writeFile, readdir } from 'fs/promises';
import { randomUUID } from 'crypto';
import { constants, existsSync, writeSync } from 'fs';
import { join, basename, isAbsolute, resolve as resolvePath } from 'path';
import { UNBUDGETABLE_TEST_SUITE_DRIFT_CATEGORIES, type UnbudgetableTestSuiteDriftCategory } from './config.js';
import { resolveHarnessRoot } from './install-freshness.js';
import { resolveRegistryPath, upsertProject, redactRemote, SCHEMA_VERSION, type ProjectRecord } from './registry.js';
import { adoptRuntimeCommitGuard as installRuntimeCommitGuard } from './worktree-prepare.js';
import type { RuntimeCommitGuardActivation } from './runtime-commit-guard.js';

// Resolve the registry path from the environment (honors $AI_CONDUCTOR_REGISTRY).
function registryPath(): string {
  return resolveRegistryPath({ env: process.env });
}

async function isGitRepo(dir: string): Promise<boolean> {
  const r = await execa('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { reject: false });
  return r.exitCode === 0 && String(r.stdout).trim() === 'true';
}

// True when `dir` is a LINKED git worktree (e.g. a daemon feature worktree
// under some project's `.worktrees/`) rather than a repo's own primary
// checkout. A linked worktree's `--git-dir` (its own per-worktree metadata
// dir) differs from `--git-common-dir` (the shared object store it borrows
// from its parent repo); a primary checkout resolves both to the same path.
// A worktree is a subdirectory of an already-registered repo, not an
// independent project — it must never be auto-registered as its own
// top-level entry (that entry becomes a permanent `path-missing` ghost the
// moment the worktree is cleaned up post-ship).
async function isLinkedWorktree(dir: string): Promise<boolean> {
  const [gitDir, commonDir] = await Promise.all([
    execa('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-dir'], {
      reject: false,
    }),
    execa('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { reject: false }),
  ]);
  if (gitDir.exitCode !== 0 || commonDir.exitCode !== 0) return false;
  return String(gitDir.stdout).trim() !== String(commonDir.stdout).trim();
}

// Discover and redact the origin remote, or undefined when there is none.
async function discoverRemote(dir: string): Promise<string | undefined> {
  const r = await execa('git', ['-C', dir, 'remote', 'get-url', 'origin'], { reject: false });
  if (r.exitCode !== 0) return undefined;
  const url = String(r.stdout).trim();
  if (!url) return undefined;
  return redactRemote(url);
}

interface GuardPublicationTransaction {
  readonly checkout: string;
  readonly record: ProjectRecord;
  readonly adoptRuntimeCommitGuard: (checkout: string) => Promise<RuntimeCommitGuardActivation>;
  readonly upsertProject: (path: string, record: ProjectRecord) => Promise<ProjectRecord[]>;
  readonly diagnostic: string;
}

/**
 * Registry publication is the last fallible admission step. Both commands use
 * this one transaction so a failed publication restores the guard and reports
 * any incomplete recovery without hiding the original failure.
 */
async function publishGuardedProject(input: GuardPublicationTransaction): Promise<void> {
  let activation: RuntimeCommitGuardActivation | undefined;
  let published = false;
  try {
    activation = await input.adoptRuntimeCommitGuard(input.checkout);
    await input.upsertProject(registryPath(), input.record);
    published = true;
    await activation.release();
  } catch (error) {
    // Publication is deliberately last. Once it has succeeded, restoring the
    // guard would break the registry's promise; report a release failure while
    // retaining the conservative lock for stale-lock recovery instead.
    if (published) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${input.diagnostic}: project was published, but activation lock recovery is needed for ${input.checkout}: ${detail}; correct the cause and rerun registration`,
      );
    }
    let recovery: unknown;
    try {
      await activation?.rollback();
    } catch (rollbackError) {
      recovery = rollbackError;
    }
    const original = error instanceof Error ? error.message : String(error);
    if (recovery !== undefined) {
      const detail = recovery instanceof Error ? recovery.message : String(recovery);
      throw new Error(
        `${input.diagnostic}: ${original}; recovery incomplete: registry publication at ${registryPath()} was not completed and earlier checkout changes could not be fully restored: ${detail}; inspect checkout ${input.checkout} and its core.hooksPath setting, correct the cause and rerun registration`,
      );
    }
    throw new Error(
      `${input.diagnostic}: ${original}; registry publication at ${registryPath()} was not completed and earlier checkout changes were restored. Correct the cause and rerun registration`,
    );
  }
}

// `conduct register [path]` — returns the process exit code.
export async function runRegister(
  pathArg?: string,
  opts: {
    /** Test seams keep storage-failure coverage independent of host permissions. */
    adoptRuntimeCommitGuard?: (checkout: string) => Promise<RuntimeCommitGuardActivation>;
    upsertProject?: (path: string, record: ProjectRecord) => Promise<ProjectRecord[]>;
  } = {},
): Promise<number> {
  const target = pathArg ?? process.cwd();
  const abs = isAbsolute(target) ? target : resolvePath(process.cwd(), target);

  if (!existsSync(abs)) {
    console.error(`conduct register: path does not exist: ${abs}`);
    return 1;
  }
  if (!(await isGitRepo(abs))) {
    console.error(`conduct register: not a git repository: ${abs}`);
    return 1;
  }
  if (await isLinkedWorktree(abs)) {
    console.error(
      `conduct register: refusing to register a linked git worktree as its own project: ${abs}\n` +
        'This path is a worktree checkout of another repository, not an independent project. ' +
        'Register the PARENT repository instead (its primary checkout).',
    );
    return 1;
  }

  const remote = await discoverRemote(abs);
  const record: ProjectRecord = {
    schemaVersion: SCHEMA_VERSION,
    name: basename(abs),
    path: abs,
    status: 'registered',
    registeredAt: new Date().toISOString(),
    ...(remote ? { remote } : {}),
  };

  try {
    await publishGuardedProject({
      checkout: abs,
      record,
      adoptRuntimeCommitGuard: opts.adoptRuntimeCommitGuard ?? installRuntimeCommitGuard,
      upsertProject: opts.upsertProject ?? upsertProject,
      diagnostic: 'conduct register: failed to activate commit protection or write registry',
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
  console.log(`Registered ${record.name} (${abs}).`);
  return 0;
}

// Minimal skeleton CLAUDE.md referencing HARNESS.md. `create` is intentionally a
// thin scaffold (ADR-003): no stack detection — that stays in /bootstrap.
function skeletonClaudeMd(name: string): string {
  return `# ${name}

This project uses the james-stoup-agents harness. Behavioral rules, model
selection, communication protocol, and conventions are defined in the harness
**HARNESS.md** — ${CLAUDE_DISPLAY_NAME} MUST read and follow it at the start of every session.

Run \`/bootstrap\` to detect the tech stack and generate full project config.
`;
}

const GITIGNORE_SKELETON = ['.pipeline/', '.daemon/', '.worktrees/', ''].join('\n');

async function dirIsNonEmpty(dir: string): Promise<boolean> {
  if (!existsSync(dir)) return false;
  try {
    const entries = await readdir(dir);
    return entries.length > 0;
  } catch {
    return false;
  }
}

export type ProjectConfigWriteOutcome = 'created' | 'already-exists';

const TEST_SUITE_VERIFICATION_TEMPLATE_ANCHOR = '# CONFIG_INIT_TEST_SUITE_VERIFICATION';
const TEST_SUITE_VERIFICATION_MODES = ['aggregate', 'scoped'] as const;
const TEST_SUITE_DRIFT_BUDGET_PRESETS = {
  strict: {
    additional_inputs: 'none',
    source: 'none',
    test_infrastructure: 'none',
    tests: 'none',
  },
  tolerant: {
    additional_inputs: 'unlimited',
    source: 20,
    test_infrastructure: 'none',
    tests: 'none',
  },
} as const;

type TestSuiteVerificationMode = (typeof TEST_SUITE_VERIFICATION_MODES)[number];
type TestSuiteDriftBudgetPreset = keyof typeof TEST_SUITE_DRIFT_BUDGET_PRESETS;

interface ConfigInitOptions {
  testSuiteMode?: string;
  testSuiteDriftBudget?: string;
  testSuiteCommand?: string;
  testSuiteScopedCommand?: string;
  unknownFlags?: string[];
  hasVerificationFlags?: boolean;
}

interface TestSuiteVerificationSelection {
  command: string;
  mode: TestSuiteVerificationMode;
  preset: TestSuiteDriftBudgetPreset;
  scopedCommand?: string;
}

function resolveVerificationSelection(options: ConfigInitOptions): TestSuiteVerificationSelection | string {
  if (
    options.testSuiteCommand !== undefined &&
    (options.testSuiteCommand.trim().length === 0 || /[\r\n]/.test(options.testSuiteCommand))
  ) {
    return 'invalid --test-suite-command: must be non-empty and single line';
  }
  if (
    options.testSuiteScopedCommand !== undefined &&
    (options.testSuiteScopedCommand.trim().length === 0 || /[\r\n]/.test(options.testSuiteScopedCommand))
  ) {
    return 'invalid --test-suite-scoped-command: must be non-empty and single line';
  }
  if (
    options.testSuiteMode !== undefined &&
    !TEST_SUITE_VERIFICATION_MODES.includes(options.testSuiteMode as TestSuiteVerificationMode)
  ) {
    return `invalid --test-suite-mode ${JSON.stringify(options.testSuiteMode)}; allowed values: ${TEST_SUITE_VERIFICATION_MODES.join(', ')}`;
  }
  if (
    options.testSuiteDriftBudget !== undefined &&
    !(options.testSuiteDriftBudget in TEST_SUITE_DRIFT_BUDGET_PRESETS)
  ) {
    return `invalid --test-suite-drift-budget ${JSON.stringify(options.testSuiteDriftBudget)}; allowed values: ${Object.keys(TEST_SUITE_DRIFT_BUDGET_PRESETS).join(', ')}`;
  }

  const mode = (options.testSuiteMode ?? 'aggregate') as TestSuiteVerificationMode;
  if (mode !== 'scoped' && options.testSuiteScopedCommand !== undefined) {
    return 'invalid --test-suite-scoped-command: only allowed when --test-suite-mode is scoped';
  }
  if (mode === 'scoped' && options.testSuiteScopedCommand === undefined) {
    return 'invalid --test-suite-scoped-command: required when --test-suite-mode is scoped';
  }
  const scopedCommand = options.testSuiteScopedCommand;
  if (mode === 'scoped' && !scopedCommand!.includes('{selectors}')) {
    return 'invalid --test-suite-scoped-command: must contain the "{selectors}" placeholder';
  }

  return {
    command: options.testSuiteCommand ?? 'npm test',
    mode,
    preset: (options.testSuiteDriftBudget ?? 'strict') as TestSuiteDriftBudgetPreset,
    ...(mode === 'scoped' ? { scopedCommand } : {}),
  };
}

const YAML_IMPLICIT_SCALAR =
  /^(?:true|false|yes|no|on|off|null|~|[-+]?\d[\d_]*(?:\.\d[\d_]*)?(?:e[-+]?\d[\d_]*)?|[-+]?\.\d[\d_]*(?:e[-+]?\d[\d_]*)?|[-+]?\.(?:inf|nan)|\d{4}-\d{1,2}-\d{1,2}(?:[Tt ].*)?)$/i;

function yamlScalar(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/.test(value) && !YAML_IMPLICIT_SCALAR.test(value)
    ? value
    : JSON.stringify(value);
}

function renderVerificationBlock(selection: TestSuiteVerificationSelection): string {
  const driftBudget = TEST_SUITE_DRIFT_BUDGET_PRESETS[selection.preset];
  const scopedCommand =
    selection.mode === 'scoped' ? `  scoped_command: ${yamlScalar(selection.scopedCommand!)}\n` : '';
  const budgetLines = Object.entries(driftBudget)
    .filter(
      ([category]) =>
        !UNBUDGETABLE_TEST_SUITE_DRIFT_CATEGORIES.includes(category as UnbudgetableTestSuiteDriftCategory),
    )
    .map(([category, bound]) => `      ${category}: ${bound}`)
    .join('\n');

  // ai-conductor:session-command-context=operator-only
  return [
    '# Test-suite verification answer recorded by ai-conductor config init.',
    'test_suite:',
    `  command: ${yamlScalar(selection.command)}`,
    scopedCommand.trimEnd(),
    '  verification:',
    `    mode: ${selection.mode}`,
    '    drift_budget:',
    budgetLines,
  ]
    .filter(Boolean)
    .join('\n');
  // /ai-conductor:session-command-context
}

async function writeProjectConfig(
  projectRoot: string,
  verification?: TestSuiteVerificationSelection,
): Promise<ProjectConfigWriteOutcome> {
  const configPath = join(projectRoot, '.ai-conductor', 'config.yml');
  if (existsSync(configPath)) return 'already-exists';

  const harnessRoot = await resolveHarnessRoot();
  if (harnessRoot === null) {
    throw new Error('unable to resolve harness root for project config template');
  }

  const templatePath = join(harnessRoot, 'templates', 'project-config.yml.template');
  await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
  try {
    if (verification === undefined) {
      await copyFile(templatePath, configPath, constants.COPYFILE_EXCL);
    } else {
      const template = await readFile(templatePath, 'utf8');
      if (!template.includes(TEST_SUITE_VERIFICATION_TEMPLATE_ANCHOR)) {
        throw new Error('project config template is missing the verification substitution anchor');
      }
      const renderedTemplatePath = join(projectRoot, '.ai-conductor', `.config-init-${randomUUID()}.tmp`);
      await writeFile(
        renderedTemplatePath,
        template.replace(TEST_SUITE_VERIFICATION_TEMPLATE_ANCHOR, renderVerificationBlock(verification)),
        'utf8',
      );
      try {
        await copyFile(renderedTemplatePath, configPath, constants.COPYFILE_EXCL);
      } finally {
        await rm(renderedTemplatePath, { force: true });
      }
    }
    return 'created';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return 'already-exists';
    }
    throw error;
  }
}

async function runConfigInit(options: ConfigInitOptions = {}, projectRoot = process.cwd()): Promise<number> {
  if ((options.unknownFlags?.length ?? 0) > 0) {
    console.error(`conduct config init: unsupported flag ${options.unknownFlags![0]}`);
    return 1;
  }

  const verification = options.hasVerificationFlags ? resolveVerificationSelection(options) : undefined;
  if (typeof verification === 'string') {
    console.error(`conduct config init: ${verification}`);
    return 1;
  }

  if (!(await isGitRepo(projectRoot))) {
    writeSync(process.stderr.fd, `conduct config init: not a git repository: ${projectRoot}\n`);
    return 1;
  }

  try {
    const outcome = await writeProjectConfig(projectRoot, verification);
    const configPath = join(projectRoot, '.ai-conductor', 'config.yml');
    const message =
      outcome === 'already-exists'
        ? `Project config already exists: ${configPath}`
        : `Created project config: ${configPath}`;
    writeSync(process.stdout.fd, `${message}\n`);
    return 0;
  } catch (error) {
    console.error(
      `conduct config init: failed to write project config: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

// `conduct create <name> [--remote url]` — returns the process exit code.
export async function runCreate(
  name: string,
  opts: {
    remote?: string;
    /** Test seam: production callers retain the real admission boundary. */
    adoptRuntimeCommitGuard?: (checkout: string) => Promise<RuntimeCommitGuardActivation>;
    upsertProject?: (path: string, record: ProjectRecord) => Promise<ProjectRecord[]>;
  } = {},
): Promise<number> {
  const target = resolvePath(process.cwd(), name);

  // No-clobber: a non-empty target writes NOTHING (no scaffold, no record).
  if (await dirIsNonEmpty(target)) {
    console.error(`conduct create: target is not empty, refusing to clobber: ${target}`);
    return 1;
  }

  try {
    await mkdir(target, { recursive: true });
    await execa('git', ['init', '-q', target]);
    await writeFile(join(target, 'CLAUDE.md'), skeletonClaudeMd(basename(target)), 'utf-8');
    await writeFile(join(target, '.gitignore'), GITIGNORE_SKELETON, 'utf-8');
    await writeProjectConfig(target);
    if (opts.remote) {
      // add-only — NO push.
      await execa('git', ['-C', target, 'remote', 'add', 'origin', opts.remote]);
    }
  } catch (e) {
    console.error(`conduct create: scaffold failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  const record: ProjectRecord = {
    schemaVersion: SCHEMA_VERSION,
    name: basename(target),
    path: target,
    status: 'created',
    registeredAt: new Date().toISOString(),
    // Redact credentials before they reach disk (FR-11). The raw URL is still
    // used for `git remote add` above (git needs the real credential); only the
    // on-disk registry record must be credential-free.
    ...(opts.remote ? { remote: redactRemote(opts.remote) } : {}),
  };

  try {
    await publishGuardedProject({
      checkout: target,
      record,
      adoptRuntimeCommitGuard: opts.adoptRuntimeCommitGuard ?? installRuntimeCommitGuard,
      upsertProject: opts.upsertProject ?? upsertProject,
      diagnostic: 'conduct create: failed to activate commit protection or write registry',
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
  console.log(`Created ${record.name} (${target}).`);
  return 0;
}

// Detect whether argv targets a registry subcommand so the CLI entry can route
// to a non-interactive handler instead of the interactive pipeline. Returns the
// matched handler invocation, or null when argv is a normal pipeline run.
export type RegistryDispatch =
  | { kind: 'register'; path?: string }
  | { kind: 'create'; name: string; remote?: string }
  | {
      kind: 'config-init';
      testSuiteMode?: string;
      testSuiteDriftBudget?: string;
      testSuiteCommand?: string;
      testSuiteScopedCommand?: string;
      unknownFlags?: string[];
      hasVerificationFlags?: boolean;
    };

export function detectRegistryCommand(argv: string[]): RegistryDispatch | null {
  // argv is process.argv: [node, entry, sub, ...]
  const args = argv.slice(2);
  const sub = args[0];
  if (sub === 'register') {
    const path = args[1] && !args[1].startsWith('-') ? args[1] : undefined;
    return { kind: 'register', path };
  }
  if (sub === 'create') {
    const rest = args.slice(1);
    let name: string | undefined;
    let remote: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--remote') {
        remote = rest[i + 1];
        i++;
      } else if (a.startsWith('--remote=')) {
        remote = a.slice('--remote='.length);
      } else if (!a.startsWith('-') && name === undefined) {
        name = a;
      }
    }
    if (name === undefined) return null;
    return { kind: 'create', name, remote };
  }
  if (sub === 'config' && args[1] === 'init') {
    let testSuiteMode: string | undefined;
    let testSuiteDriftBudget: string | undefined;
    let testSuiteCommand: string | undefined;
    let testSuiteScopedCommand: string | undefined;
    const unknownFlags: string[] = [];
    let hasVerificationFlags = false;
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--test-suite-mode') {
        hasVerificationFlags = true;
        testSuiteMode = args[++i] ?? '';
      } else if (arg.startsWith('--test-suite-mode=')) {
        hasVerificationFlags = true;
        testSuiteMode = arg.slice('--test-suite-mode='.length);
      } else if (arg === '--test-suite-drift-budget') {
        hasVerificationFlags = true;
        testSuiteDriftBudget = args[++i] ?? '';
      } else if (arg.startsWith('--test-suite-drift-budget=')) {
        hasVerificationFlags = true;
        testSuiteDriftBudget = arg.slice('--test-suite-drift-budget='.length);
      } else if (arg === '--test-suite-command') {
        hasVerificationFlags = true;
        testSuiteCommand = args[++i] ?? '';
      } else if (arg.startsWith('--test-suite-command=')) {
        hasVerificationFlags = true;
        testSuiteCommand = arg.slice('--test-suite-command='.length);
      } else if (arg === '--test-suite-scoped-command') {
        hasVerificationFlags = true;
        testSuiteScopedCommand = args[++i] ?? '';
      } else if (arg.startsWith('--test-suite-scoped-command=')) {
        hasVerificationFlags = true;
        testSuiteScopedCommand = arg.slice('--test-suite-scoped-command='.length);
      } else if (arg.startsWith('--')) {
        unknownFlags.push(arg);
      }
    }
    return {
      kind: 'config-init',
      testSuiteMode,
      testSuiteDriftBudget,
      testSuiteCommand,
      testSuiteScopedCommand,
      ...(unknownFlags.length > 0 ? { unknownFlags } : {}),
      hasVerificationFlags,
    };
  }
  return null;
}

// Read a record back (used by integration helpers/tests). Thin re-export shim.
export async function dispatchRegistry(d: RegistryDispatch): Promise<number> {
  if (d.kind === 'register') return runRegister(d.path);
  if (d.kind === 'config-init') {
    return runConfigInit({
      testSuiteMode: d.testSuiteMode,
      testSuiteDriftBudget: d.testSuiteDriftBudget,
      testSuiteCommand: d.testSuiteCommand,
      testSuiteScopedCommand: d.testSuiteScopedCommand,
      unknownFlags: d.unknownFlags,
      hasVerificationFlags: d.hasVerificationFlags,
    });
  }
  return runCreate(d.name, { remote: d.remote });
}

// Convenience for callers that prefer to read the registry path.
export { registryPath };
