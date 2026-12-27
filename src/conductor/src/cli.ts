import { Command } from 'commander';
export { detectDoneWhenAcceptCommand } from './engine/done-when-accept-cli.js';
import { CLAUDE_DISPLAY_NAME } from './execution/provider-catalog.js';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { ViewMode } from './ui/types.js';
import type { EffortLevel, MarkdownViewerConfig, MermaidRendererConfig } from './types/config.js';
import { scanPlanProtectedTargets } from './engine/plan-protected-targets.js';
import { loadMergedConfigForRead, projectConfigPath, validateConfig } from './engine/config.js';
import { readUserConfig, userConfigPath, writeUserConfig } from './engine/user-config.js';
import { grantStorePath } from './engine/decide-entry-policy.js';
import { resolveMainRepoRootStrict } from './engine/park-marker.js';
import { DEFAULT_IDLE_POLL_SECONDS } from './engine/daemon-command-defaults.js';
import { KICKBACK_BUDGET_GATES, kickbackBudgetActionsForFlag } from './engine/kickback-budget-command.js';

export {
  KICKBACK_BUDGET_GATES,
  detectKickbackBudgetCommand,
  type KickbackBudgetDispatch,
} from './engine/kickback-budget-command.js';
export { detectPrdPolicyReviseCommand, type PrdPolicyReviseCommand } from './engine/prd-policy-revise-cli.js';

const VALID_EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface CLIOptions {
  featureDesc?: string;
  resume: boolean;
  fresh: boolean;
  auto: boolean;
  status: boolean;
  from?: string;
  cleanup: boolean;
  reset: boolean;
  cooldown: number;
  /**
   * Claude model override applied to every step. Overrides config and defaults.
   * Useful for testing ("--model haiku") or forcing a specific model across the board.
   */
  model?: string;
  /**
   * Effort level override applied to every step. Overrides config and defaults.
   * Must be one of the known levels: low | medium | high | xhigh | max.
   */
  effort?: EffortLevel;
  /** Dashboard layout: full (default), focus (current step + tail), log (tail only). */
  view: ViewMode;
  /** Max lines of last-step stdout to display. 0 disables the tail pane. */
  tailLines: number;
  /** Run every step in interactive Claude REPL mode (no -p flag). */
  interactive: boolean;
  /**
   * Non-mutating diagnostic. Loads state for the named (or auto-detected)
   * feature, re-verifies the SHIP-phase completion predicates, and prints
   * any inconsistencies. Exits 0 when state is consistent, 1 when state
   * is marked complete but evidence is missing. Never modifies anything.
   */
  diagnose: boolean;
  /**
   * Print run summary from .pipeline/events.jsonl and exit.
   * Renders step durations, retry hotspots, and token spend tables.
   * Read-only — does NOT start a Claude session.
   */
  report: boolean;
}

// Daemon mode (Phase 6) is its own subcommand (`ai-conductor daemon …`), parsed by
// detectDaemonCommand in engine/daemon-command.ts and dispatched from index.ts
// before the interactive pipeline boots — NOT a flag on the base program. See
// DaemonCommandOptions there for the daemon's own options.

// The inline-pipeline option surface. Shared by the base program (used by
// parseArgs) and the `inline` subcommand declaration (used for --help) so the two
// never drift. A bare `[feature]` positional plus all pipeline flags.
function applyPipelineOptions(cmd: Command): Command {
  return cmd
    .argument('[feature]', 'Feature description')
    .option('--resume', 'Resume from last state')
    .option(
      '--fresh',
      'Start a new feature; skip auto-resume even if a worktree for this feature description already exists',
    )
    .option(
      '--auto',
      'Deprecated and rejected: use `ai-conductor daemon start` instead; cannot be combined with --interactive',
    )
    .option('--status', 'Show dashboard only')
    .option('--from <step>', 'Start from specific step')
    .option('--cleanup', 'Clean up worktrees')
    .option('--reset', 'Clear state')
    .option('--cooldown <seconds>', 'Cooldown between steps in seconds', '10')
    .option(
      '--model <name>',
      `Override ${CLAUDE_DISPLAY_NAME} model for every step (e.g. haiku, sonnet, opus, or full model ID)`,
    )
    .option('--effort <level>', 'Override effort for every step: low | medium | high | xhigh | max')
    .option('--view <mode>', 'Dashboard layout: full | focus | log', 'full')
    .option('--tail-lines <n>', 'Max lines to show in post-step tail pane (0 disables)', '20')
    .option(
      '--interactive',
      `Run every step in interactive ${CLAUDE_DISPLAY_NAME} REPL mode (no -p flag); cannot be combined with --auto`,
    )
    .option(
      '--diagnose',
      'Diagnose conductor state (non-mutating); reports SHIP-phase evidence gaps and exits non-zero if state is marked complete but evidence is missing',
    )
    .option(
      '--report',
      'Print run summary from .pipeline/events.jsonl (step durations, retry hotspots, token spend) and exit',
    );
}

// Base program: parses the inline-pipeline args AFTER the `inline` subcommand
// token has been stripped (see detectInline). It carries the flags but no
// subcommands, so a feature description is never mistaken for an unknown command.
function createBaseProgram(): Command {
  const program = new Command();
  program
    .name('ai-conductor')
    .description(
      'Orchestrate SDLC pipeline — two loops: the build/ship daemon (`daemon`) and the ' +
        'engineer/brain idea→spec loop (`engineer`, or `engineer --help` for its full command reference)',
    );
  return applyPipelineOptions(program);
}

/**
 * The inline pipeline now runs under an explicit `inline` subcommand
 * (`ai-conductor inline "<feature>"`), not as a bare positional. detectInline strips
 * that token so parseArgs sees just the feature + flags.
 *
 * @returns isInline=true and the argv with `inline` removed when argv[2] is
 *   `inline`; otherwise isInline=false and argv unchanged.
 */
export function detectInline(argv: string[]): { isInline: boolean; rest: string[] } {
  if (argv[2] === 'inline') {
    return { isInline: true, rest: [argv[0], argv[1], ...argv.slice(3)] };
  }
  return { isInline: false, rest: argv };
}

export interface PlanProtectedTargetsDispatch {
  kind: 'plan-protected-targets';
  path: string;
}

export interface UserConfigReadDispatch {
  kind: 'user-config-read';
  path: string;
}

export interface UserConfigWriteDispatch {
  kind: 'user-config-write';
  section: 'markdown_viewer' | 'mermaid_renderer';
  preset: string;
  command: string;
  args: string[];
  mode: NonNullable<MarkdownViewerConfig['mode']> | MermaidRendererConfig['mode'];
}

export interface UserConfigSetDispatch {
  kind: 'user-config-set';
  path: string;
  value: string;
}

export type BuildReviewFindingsDispatch = {
  readonly kind: 'findings';
  readonly feature: string;
  readonly child?: string;
  readonly format: 'human' | 'json';
};

export type BuildReviewAcceptDispatch = {
  readonly kind: 'accept';
  readonly feature: string;
  readonly child?: string;
  readonly lapId: string;
  readonly findingId: string;
  readonly rationale: string;
};

export type BuildReviewResolveCaseDispatch = {
  readonly kind: 'resolve-case';
  readonly feature: string;
  readonly caseId: string;
  readonly rationale: string;
  readonly child?: string;
};

export type BuildReviewRecordReducedCoverageDispatch = {
  readonly kind: 'record-reduced-coverage';
  readonly feature: string;
  readonly child?: string;
  readonly lapId: string;
  readonly rubric: string;
  readonly rationale: string;
};

/** Detect the read-only `build-review findings --feature <slug> [--child <id>] [--json]` command. */
export function detectBuildReviewFindingsCommand(argv: string[]): BuildReviewFindingsDispatch | null {
  if (argv[2] !== 'build-review' || argv[3] !== 'findings') return null;
  const args = argv.slice(4);
  const featureIndex = args.indexOf('--feature');
  const feature = featureIndex >= 0 ? args[featureIndex + 1] : undefined;
  const childIndex = args.indexOf('--child');
  const child = childIndex >= 0 ? args[childIndex + 1] : undefined;
  const expected = [
    '--feature',
    feature,
    ...(child === undefined ? [] : ['--child', child]),
    ...(args.includes('--json') ? ['--json'] : []),
  ];
  const recognized = args.length === expected.length && expected.every((value, index) => args[index] === value);
  if (!feature || !recognized || !/^[a-z0-9][a-z0-9-]*$/.test(feature)) return null;
  return {
    kind: 'findings',
    feature,
    ...(child === undefined ? {} : { child }),
    format: args.includes('--json') ? 'json' : 'human',
  };
}

/** Detect only the fully bound, operator-only acceptance grammar. */
export function detectBuildReviewAcceptCommand(argv: string[]): BuildReviewAcceptDispatch | null {
  if (argv[2] !== 'build-review' || argv[3] !== 'accept') return null;
  const args = argv.slice(4);
  const read = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const feature = read('--feature');
  const child = read('--child');
  const lapId = read('--lap');
  const findingId = read('--finding');
  const rationale = read('--rationale');
  const expected = [
    '--feature',
    feature,
    ...(child === undefined ? [] : ['--child', child]),
    '--lap',
    lapId,
    '--finding',
    findingId,
    '--rationale',
    rationale,
  ];
  if (
    args.length !== expected.length ||
    expected.some((value, index) => args[index] !== value) ||
    !feature ||
    !lapId ||
    !findingId ||
    !rationale ||
    !/^[a-z0-9][a-z0-9-]*$/.test(feature)
  )
    return null;
  return { kind: 'accept', feature, ...(child === undefined ? {} : { child }), lapId, findingId, rationale };
}

/** Detect only the fully bound, operator-only case-resolution grammar. */
export function detectBuildReviewResolveCaseCommand(argv: string[]): BuildReviewResolveCaseDispatch | null {
  if (argv[2] !== 'build-review' || argv[3] !== 'resolve-case') return null;
  const args = argv.slice(4);
  const read = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const feature = read('--feature');
  const child = read('--child');
  const caseId = read('--case');
  const rationale = read('--rationale');
  const expected = [
    '--feature',
    feature,
    ...(child === undefined ? [] : ['--child', child]),
    '--case',
    caseId,
    '--rationale',
    rationale,
  ];
  if (
    args.length !== expected.length ||
    expected.some((value, index) => args[index] !== value) ||
    !feature ||
    !caseId ||
    !rationale ||
    !/^[a-z0-9][a-z0-9-]*$/.test(feature)
  )
    return null;
  return { kind: 'resolve-case', feature, caseId, rationale, ...(child === undefined ? {} : { child }) };
}

/** Detect only the fully bound, operator-only reduced-coverage grammar. */
export function detectBuildReviewRecordReducedCoverageCommand(
  argv: string[],
): BuildReviewRecordReducedCoverageDispatch | null {
  if (argv[2] !== 'build-review' || argv[3] !== 'record-reduced-coverage') return null;
  const args = argv.slice(4);
  const read = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const feature = read('--feature');
  const child = read('--child');
  const lapId = read('--lap');
  const rubric = read('--rubric');
  const rationale = read('--rationale');
  const expected = [
    '--feature',
    feature,
    ...(child === undefined ? [] : ['--child', child]),
    '--lap',
    lapId,
    '--rubric',
    rubric,
    '--rationale',
    rationale,
  ];
  if (
    args.length !== expected.length ||
    expected.some((value, index) => args[index] !== value) ||
    !feature ||
    !lapId ||
    !rubric ||
    !rationale ||
    !/^[a-z0-9][a-z0-9-]*$/.test(feature)
  )
    return null;
  return {
    kind: 'record-reduced-coverage',
    feature,
    ...(child === undefined ? {} : { child }),
    lapId,
    rubric,
    rationale,
  };
}

/** Detect `conduct config read <dotted.path>` without starting the pipeline. */
export function detectUserConfigReadCommand(argv: string[]): UserConfigReadDispatch | null {
  if (argv[2] !== 'config' || argv[3] !== 'read' || !argv[4]) return null;
  return { kind: 'user-config-read', path: argv[4] };
}

/** Detect `conduct config write <section> <preset> <command> <args> <mode>`. */
export function detectUserConfigWriteCommand(argv: string[]): UserConfigWriteDispatch | null {
  const [section, preset, command, args, mode] = argv.slice(4);
  if (
    argv[2] !== 'config' ||
    argv[3] !== 'write' ||
    (section !== 'markdown_viewer' && section !== 'mermaid_renderer') ||
    !preset ||
    command === undefined ||
    args === undefined ||
    (mode !== 'inline' && mode !== 'blocking' && mode !== 'external')
  ) {
    return null;
  }
  return {
    kind: 'user-config-write',
    section,
    preset,
    command,
    args: args.split(/\s+/).filter(Boolean),
    mode,
  };
}

/** Detect `conduct config set <dotted.path> <scalar>` without starting the pipeline. */
export function detectUserConfigSetCommand(argv: string[]): UserConfigSetDispatch | null {
  if (argv[2] !== 'config' || argv[3] !== 'set' || !argv[4] || argv[5] === undefined) {
    return null;
  }
  return { kind: 'user-config-set', path: argv[4], value: argv[5] };
}

/** Print a scalar effective-config value for shell callers. */
export async function userConfigReadCommand(
  cmd: UserConfigReadDispatch,
  write: (output: string) => void = (output) => process.stdout.write(output),
): Promise<number> {
  const projectRoot = process.cwd();
  if (existsSync(projectConfigPath(projectRoot))) {
    const result = await loadMergedConfigForRead(projectRoot);
    if (!result.ok) {
      write(`Unable to read config: ${result.error.message}\n`);
      return 1;
    }
    return writeConfigValue(result.config, cmd.path, write);
  }

  const { config, parseError } = await readUserConfig();
  if (parseError) {
    write(`Unable to read user config at ${userConfigPath()}: ${parseError}\n`);
    return 1;
  }
  return writeConfigValue(config, cmd.path, write);
}

function writeConfigValue(config: object, path: string, write: (output: string) => void): number {
  let value: unknown = config as Record<string, unknown>;
  for (const segment of path.split('.')) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      value = undefined;
      break;
    }
    value = (value as Record<string, unknown>)[segment];
  }
  write(`${Array.isArray(value) ? value.join(' ') : (value ?? '')}\n`);
  return 0;
}

/** Set one user-scoped viewer or renderer section without replacing other config. */
export async function userConfigWriteCommand(
  cmd: UserConfigWriteDispatch,
  write: (output: string) => void = (output) => process.stderr.write(output),
): Promise<number> {
  const { config, parseError } = await readUserConfig();
  if (parseError) {
    write(`Unable to read user config at ${userConfigPath()}: ${parseError}\n`);
    return 1;
  }
  config[cmd.section] = {
    preset: cmd.preset,
    command: cmd.command,
    args: cmd.args,
    mode: cmd.mode,
  };
  try {
    await writeUserConfig(config);
    return 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    write(`Unable to write user config at ${userConfigPath()}: ${reason}\n`);
    return 1;
  }
}

/** Set one validated conductor value without replacing other user configuration. */
export async function userConfigSetCommand(
  cmd: UserConfigSetDispatch,
  write: (output: string) => void = (output) => process.stderr.write(output),
): Promise<number> {
  const { config, parseError } = await readUserConfig();
  if (parseError) {
    write(`Unable to read user config at ${userConfigPath()}: ${parseError}\n`);
    return 1;
  }

  if (cmd.path === 'spec_owner') {
    if (!cmd.value.trim()) {
      write('spec_owner must be non-empty\n');
      return 1;
    }
    const prospectiveValidation = validateConfig({ spec_owner: cmd.value }, undefined, { materializeDefaults: false });
    if (!prospectiveValidation.ok) {
      write(`${prospectiveValidation.error.message}\n`);
      return 1;
    }
    config.spec_owner = cmd.value;
    try {
      await writeUserConfig(config);
      return 0;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      write(`Unable to write user config at ${userConfigPath()}: ${reason}\n`);
      return 1;
    }
  }

  const [section, key, ...rest] = cmd.path.split('.');
  if (section !== 'conductor' || !key || rest.length > 0) {
    write(`Unsupported user config path: ${cmd.path}\n`);
    return 1;
  }

  const current = config.conductor ?? {};
  const currentValidation = validateConfig({ conductor: current }, undefined, { materializeDefaults: false });
  if (!currentValidation.ok) {
    write(`${currentValidation.error.message}\n`);
    return 1;
  }

  const value =
    key === 'auto_check' && (cmd.value === 'true' || cmd.value === 'false') ? cmd.value === 'true' : cmd.value;
  const conductor = { ...current, [key]: value };
  const prospectiveValidation = validateConfig({ conductor }, undefined, { materializeDefaults: false });
  if (!prospectiveValidation.ok) {
    write(`${prospectiveValidation.error.message}\n`);
    return 1;
  }

  config.conductor = conductor;
  try {
    await writeUserConfig(config);
    return 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    write(`Unable to write user config at ${userConfigPath()}: ${reason}\n`);
    return 1;
  }
}

export interface DecideGrantDispatch {
  kind: 'decide-grant';
  slug: string;
  step: string;
  reason: string;
}

export type {
  StackLandAbandonDispatch,
  StackLandDispatch,
  StackLandDoneDispatch,
  StackLandOpenDispatch,
  StackOwnersDispatch,
  StackRoundsCloseDispatch,
  StackRoundsDispatch,
  StackRoundsInspectDispatch,
} from './types/cli.js';
import type { StackLandDispatch, StackOwnersDispatch, StackRoundsDispatch } from './types/cli.js';

/** Parse the read-only ownership evidence grammar. */
export function detectStackOwnersCommand(argv: readonly string[]): StackOwnersDispatch | null {
  if (argv[2] !== 'stack' || argv[3] !== 'owners') return null;
  const paths: string[] = [];
  let slug: string | undefined;
  let diff: string | undefined;
  for (let index = 4; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined || !['--slug', '--path', '--diff'].includes(flag ?? '')) return null;
    if (flag === '--path') {
      paths.push(value);
      continue;
    }
    if (flag === '--slug' && slug === undefined) {
      slug = value;
      continue;
    }
    if (flag === '--diff' && diff === undefined) {
      diff = value;
      continue;
    }
    return null;
  }
  if (!slug || slug.includes('/') || slug === '.' || slug === '..' || (paths.length === 0) === (diff === undefined))
    return null;
  return { kind: 'stack-owners', slug, paths, ...(diff === undefined ? {} : { diff }) };
}

export interface StackRestackResolveDispatch {
  kind: 'stack-restack-resolve';
  slug: string;
  child: string;
  tip?: string;
  decision?: string;
}
export function detectStackRestackResolveCommand(argv: readonly string[]): StackRestackResolveDispatch | null {
  if (argv[2] !== 'stack' || argv[3] !== 'restack-resolve') return null;
  const values = new Map<string, string>();
  for (let index = 4; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (
      !flag ||
      value === undefined ||
      !['--slug', '--child', '--tip', '--decision'].includes(flag) ||
      values.has(flag)
    )
      return null;
    values.set(flag, value);
  }
  const slug = values.get('--slug');
  const child = values.get('--child');
  const tip = values.get('--tip');
  const decision = values.get('--decision');
  // Preserve a well-formed command with an invalid answer shape so the
  // dispatcher can issue its durable, side-effect-free refusal rather than
  // falling through to the foreground pipeline.
  if (!slug || !child || values.size < 2 || slug.includes('/') || slug === '.' || slug === '..') return null;
  return {
    kind: 'stack-restack-resolve',
    slug,
    child,
    ...(tip === undefined ? {} : { tip }),
    ...(decision === undefined ? {} : { decision }),
  };
}

/** Parse the open, declaration, and abandon grammars. */
export function detectStackLandCommand(argv: readonly string[]): StackLandDispatch | null {
  if (argv[2] !== 'stack' || argv[3] !== 'land') return null;
  if (argv.length === 7 && argv[4] === '--slug' && argv[5] && argv[6] === '--done') {
    const slug = argv[5];
    return slug.includes('/') || slug === '.' || slug === '..' ? null : { kind: 'stack-land-done', slug };
  }
  if (argv.length === 7 && argv[4] === '--slug' && argv[5] && argv[6] === '--abandon') {
    const slug = argv[5];
    return slug.includes('/') || slug === '.' || slug === '..' ? null : { kind: 'stack-land-abandon', slug };
  }
  const values = new Map<string, string>();
  const carry: string[] = [];
  for (let index = 4; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || value === undefined || !['--slug', '--child', '--carry', '--reason'].includes(flag)) return null;
    if (flag === '--carry') {
      carry.push(value);
      continue;
    }
    if (values.has(flag)) return null;
    values.set(flag, value);
  }
  const slug = values.get('--slug');
  const child = values.get('--child');
  const reason = values.get('--reason');
  if (
    !slug ||
    !child ||
    reason === undefined ||
    values.size !== 3 ||
    slug.includes('/') ||
    slug === '.' ||
    slug === '..'
  )
    return null;
  return { kind: 'stack-land', slug, child, carry, reason };
}

/** Parse the routed-round inspection and close grammars. */
export function detectStackRoundsCommand(argv: readonly string[]): StackRoundsDispatch | null {
  if (argv[2] !== 'stack' || argv[3] !== 'rounds') return null;
  const values = new Map<string, string>();
  for (let index = 4; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || value === undefined || !['--slug', '--close', '--reason'].includes(flag) || values.has(flag))
      return null;
    values.set(flag, value);
  }
  const slug = values.get('--slug');
  if (!slug || slug.includes('/') || slug === '.' || slug === '..') return null;
  const roundId = values.get('--close');
  const reason = values.get('--reason');
  if (roundId === undefined && reason === undefined && values.size === 1) {
    return { kind: 'stack-rounds-inspect', slug };
  }
  if (roundId === undefined || reason === undefined || values.size !== 3) return null;
  return { kind: 'stack-rounds-close', slug, roundId, reason };
}

/**
 * Isolate detector fallthrough from the eventual CLI entry-point wiring.
 * A rejected vector must never reach a stack-rounds dispatcher.
 */
export async function dispatchStackRoundsIfDetected(
  command: StackRoundsDispatch | null,
  dispatch: (command: StackRoundsDispatch) => Promise<number> | number,
): Promise<number | null> {
  return command === null ? null : dispatch(command);
}

export type { HaltClearDispatch } from './types/cli.js';
import type { HaltClearDispatch } from './types/cli.js';

/** Parse the operator halt-clear command without starting the pipeline. */
export function detectHaltClearCommand(argv: string[]): HaltClearDispatch | null {
  if (argv[2] !== 'halt' || argv[3] !== 'clear') return null;
  const values = new Map<string, string>();
  for (let index = 4; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || value === undefined || !['--feature', '--rationale'].includes(flag) || values.has(flag)) return null;
    values.set(flag, value);
  }
  const feature = values.get('--feature');
  if (!feature || feature.includes('/') || feature === '.' || feature === '..') return null;
  return { kind: 'halt-clear', feature, rationale: values.get('--rationale') };
}

export type { ReviewHistoryRestartDispatch } from './types/cli.js';
import type { ReviewHistoryRestartDispatch } from './types/cli.js';

/**
 * Parse `review-history restart` without starting the pipeline.  A missing
 * rationale is carried through so the dispatcher refuses it explicitly.
 */
export function detectReviewHistoryRestartCommand(argv: string[]): ReviewHistoryRestartDispatch | null {
  if (argv[2] !== 'review-history' || argv[3] !== 'restart') return null;
  const values = new Map<string, string>();
  for (let index = 4; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (
      !flag ||
      value === undefined ||
      !['--feature', '--gate', '--fault', '--rationale'].includes(flag) ||
      values.has(flag)
    )
      return null;
    values.set(flag, value);
  }
  const feature = values.get('--feature');
  const gate = values.get('--gate');
  const fault = values.get('--fault');
  if (!feature || feature.includes('/') || feature === '.' || feature === '..' || !fault) return null;
  if (gate !== 'prd_audit' && gate !== 'architecture_review_as_built') return null;
  return { kind: 'review-history-restart', feature, gate, fault, rationale: values.get('--rationale') };
}

export interface DecideGrantCommandDeps {
  readonly resolveMainRoot?: (cwd: string) => Promise<string | null>;
  readonly stdout?: (message: string) => void;
  readonly stderr?: (message: string) => void;
}

/** Parse the explicit, operator-only DECIDE grant command without booting the pipeline. */
export function detectDecideGrantCommand(argv: string[]): DecideGrantDispatch | null {
  if (argv[2] !== 'decide-grant') return null;
  const values = new Map<string, string>();
  for (let index = 3; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || !value || !['--slug', '--step', '--reason'].includes(flag) || values.has(flag)) {
      return null;
    }
    values.set(flag, value);
  }
  const slug = values.get('--slug');
  const step = values.get('--step');
  const reason = values.get('--reason');
  if (!slug || !step || !reason || values.size !== 3 || slug.includes('/') || slug === '.' || slug === '..') {
    return null;
  }
  return { kind: 'decide-grant', slug, step, reason };
}

/** Write the sole durable authorization artifact for one autonomous DECIDE entry. */
export async function dispatchDecideGrantCommand(
  command: DecideGrantDispatch,
  cwd: string = process.cwd(),
  deps: DecideGrantCommandDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((message: string) => process.stdout.write(message));
  const stderr = deps.stderr ?? ((message: string) => process.stderr.write(message));
  // `plan` is ungrantable — refused here as well as in the policy, so the operator
  // learns at the point of the mistake rather than from a HALT one dispatch later.
  if (command.step === 'plan') {
    stderr(
      "decide-grant: 'plan' cannot be granted — the daemon may not re-plan. " +
        'Drive the plan revision interactively, then resume the feature.\n',
    );
    return 2;
  }

  const mainRoot = await (deps.resolveMainRoot ?? resolveMainRepoRootStrict)(cwd);
  if (mainRoot === null) {
    stderr(`decide-grant: unresolved repository from '${cwd}'; grant was not recorded.\n`);
    return 1;
  }

  // The grant is daemon-owned and lives OUTSIDE the feature worktree: a build agent
  // writing its own `.pipeline/decide-grant.json` must not be able to authorize itself.
  const grantPath = grantStorePath(mainRoot, command.slug);
  await mkdir(dirname(grantPath), { recursive: true });
  await writeFile(
    grantPath,
    JSON.stringify({
      version: 1,
      step: command.step,
      reason: command.reason,
      grantedAt: new Date().toISOString(),
      grantedBy: 'operator',
    }) + '\n',
    'utf-8',
  );
  stdout(`DECIDE grant recorded for '${command.step}' in '${command.slug}' at '${grantPath}'.\n`);
  return 0;
}

/** Parse argv for `ai-conductor plan-protected-targets <path>` without I/O. */
export function detectPlanProtectedTargetsCommand(argv: string[]): PlanProtectedTargetsDispatch | null {
  if (argv[2] !== 'plan-protected-targets' || !argv[3]) return null;
  return { kind: 'plan-protected-targets', path: argv[3] };
}

/**
 * Read and scan exactly the named plan. The command is intentionally blocking:
 * violations are printed in full and produce a non-zero exit code, while a
 * clean plan exits zero. It never writes to the repository.
 */
export async function planProtectedTargetsCommand(
  cmd: PlanProtectedTargetsDispatch,
  deps: {
    print?: (message: string) => void;
    readFile?: (path: string, encoding: BufferEncoding) => Promise<string>;
  } = {},
): Promise<number> {
  const print = deps.print ?? console.log;
  const readPlan = deps.readFile ?? readFile;
  const planText = await readPlan(cmd.path, 'utf8');
  const planStem = basename(cmd.path, '.md');
  const violations = scanPlanProtectedTargets(planText, planStem);

  if (violations.length === 0) {
    print('No protected-target violations found.');
    return 0;
  }

  for (const { taskId, path } of violations) {
    print(
      `Task ${taskId}: ${path} — return this amendment to DECIDE; BUILD tasks must not target protected artifacts.`,
    );
  }
  return 1;
}

/** Register operator-directed DECIDE authorization in the discoverable CLI. */
function registerCommands(program: Command): void {
  program
    .command('decide-grant')
    .description('Authorize one named autonomous DECIDE step for one feature')
    .requiredOption('--slug <slug>', 'Feature worktree slug')
    .requiredOption('--step <step>', 'DECIDE step to authorize')
    .requiredOption('--reason <reason>', 'Operator reason for this one-time grant');
}

export function createProgram(): Command {
  const program = createBaseProgram();

  // Version report. Declared here (not on the base program) because parseArgs
  // parses the base program for the inline pipeline, and a commander-owned
  // `--version` there would intercept before index.ts could dispatch. Both
  // spellings are dispatched in index.ts (detectVersionCommand); these
  // declarations exist so `--help` documents them.
  program.option('-V, --version', 'Print the harness version and the pinned engine build, then exit');
  // Inline pipeline subcommand. This is the DEFAULT mode — running the SDLC
  // pipeline in the foreground (`ai-conductor inline "<feature>"`), the counterpart to
  // the background `daemon`. Dispatched in index.ts (detectInline) before the
  // pipeline boots; declared here with the full pipeline option surface so
  // `--help` and `ai-conductor inline --help` list it.
  applyPipelineOptions(
    program.command('inline').description('Run the SDLC pipeline inline, in the foreground (the default mode)'),
  );

  program.command('version').description('Print the harness version and the pinned engine build, then exit');

  // Foreground monitor. index.ts dispatches it before the daemon and pipeline
  // boot paths; this declaration is help-only and must not add a second route.
  program
    .command('monitor <project>')
    .option('--provider <provider>', 'Provider for guided sessions')
    .option('--model <model>', 'Model for guided sessions')
    .option('--effort <effort>', 'Effort for guided sessions')
    .description('Guide resolution of halted features across `all` registered projects or one named `<project>`');

  // Dispatched in index.ts before normal CLI bootstrapping.
  program.command('update [args...]').allowUnknownOption().description('Update the harness checkout');

  // Registry subcommands (Phase 9.2). These are NON-INTERACTIVE: they run to
  // completion and exit, rather than entering the interactive pipeline. The
  // actual dispatch happens in index.ts (detectRegistryCommand) before the
  // pipeline boots; these declarations exist so `--help` lists them and so the
  // CLI surface is discoverable via createProgram().commands.
  program
    .command('register [path]')
    .description('Register an existing git repository in the project registry (~/.ai-conductor/registry.json)');
  program
    .command('create <name>')
    .description('Scaffold a new project (git init + skeleton CLAUDE.md + .gitignore) and register it')
    .option('--remote <url>', 'Add an origin remote (add-only, no push)');
  const rateCard = program
    .command('rate-card')
    .description('Maintain the committed per-model token price card (.ai-conductor/rate-card.json)');
  rateCard
    .command('refresh')
    .description(
      'Fetch upstream model prices, prune to the models this project routes to, and rewrite the card with a fresh as_of',
    )
    .option('--model <id>', 'Also price this model id (repeatable)');
  program
    .command('decisions [term]')
    .description('Query the local decision corpus')
    .option('--kind <kind>', 'Filter by record kind')
    .option('--status <status>', 'Filter by disposition')
    .option('--json', 'Print rows as JSON');
  rateCard.command('show').description('Print the committed rate card: as_of, source, and each model rate');
  const config = program.command('config').description('Manage project- and user-scoped harness configuration');
  config
    .command('init')
    .description('Create project-scoped .ai-conductor/config.yml from the template if absent')
    .option('--test-suite-mode <mode>', 'Test-suite verification mode: aggregate or scoped')
    .option('--test-suite-drift-budget <preset>', 'Test-suite drift-budget preset: strict or tolerant')
    .option('--test-suite-command <command>', 'Aggregate test command recorded in the project config')
    .option('--test-suite-scoped-command <command>', 'Selected-test command recorded for scoped verification');
  config
    .command('read <path>')
    .description(
      'Print a value from effective configuration: project-over-user when a project config exists, user configuration otherwise',
    );
  config
    .command('write <section> <preset> <command> <args> <mode>')
    .description('Write a viewer or renderer section to user-scoped ~/.ai-conductor/config.yml');
  config
    .command('set <path> <value>')
    .description('Set a validated user-scoped conductor value in ~/.ai-conductor/config.yml');

  // Engineer subcommands (Phase 9.3). NON-INTERACTIVE: dispatched by index.ts
  // (detectEngineerCommand) before the pipeline boots. Bare `engineer` launches the
  // interactive idea→spec loop; the rest are the deterministic primitives the
  // /composer skill calls. Declared with their options so the full --help reference
  // documents them.
  const engineer = program
    .command('engineer')
    .description('Supervisor engineer: launch the interactive idea→spec loop (run bare), or call a primitive below');
  engineer.command('projects').description('List registered projects as JSON (name, path, description, tags)');
  engineer
    .command('worktree')
    .description('Create the per-idea worktree used to author a spec')
    .option('--project <name>', 'Target project name (resolved from the registry)')
    .option('--idea <idea>', 'The idea being worked (drives slug + branch naming)');
  engineer
    .command('land')
    .description('Commit the already-authored .docs spec artifacts onto a spec/<slug> branch')
    .option('--project <name>', 'Target project name (resolved from the registry)')
    .option('--idea <idea>', 'The idea/spec being landed (slug + commit message)')
    .option('--worktree <path>', 'Path to the per-idea worktree produced by `engineer worktree`')
    .option('--source-ref <ref>', 'Intake write-back anchor for github-issues-sourced ideas');
  engineer
    .command('handoff')
    .description('Open the spec PR (local-commit fallback when no remote) and nudge the target daemon')
    .option('--project <name>', 'Target project name (resolved from the registry)')
    .option('--branch <branch>', 'The spec/<slug> branch produced by `engineer land`')
    .option('--worktree <path>', 'Path to the per-idea worktree produced by `engineer worktree`')
    .option('--source-ref <ref>', 'Intake write-back anchor for github-issues-sourced ideas');
  engineer
    .command('poll')
    .description('Poll configured intake sources (e.g. github-issues) and enqueue new ideas into the durable inbox');
  engineer
    .command('claim')
    .description('Atomically dequeue the oldest pending idea from the inbox for the operator to work');
  engineer.command('forget <sourceRef>').description('Drop a ledger entry and strip its intake label');
  engineer
    .command('resolve <sourceRef>')
    .description('Mark a claimed ledger entry as delivered when the normal write-back failed')
    .option('--pr-url <url>', 'The PR URL to stamp onto the ledger entry')
    .option('--branch <branch>', 'The branch to stamp onto the ledger entry');
  engineer
    .command('migrate-issue-deps')
    .description('One-time migration of prose-based issue dependency references to structured links')
    .option('--confirm', 'Apply the migration (default: dry-run only, zero writes)');

  // Task subcommand (Task 7). NON-INTERACTIVE: dispatched by index.ts
  // (detectTaskCommand) before the pipeline boots. Routes to task start/done/status
  // operations. Declared here so `--help` lists it.
  program
    .command('task <command> [id]')
    .description('Manage task execution: task start <id> | task done <id> | task status [--child <n>]')
    .addHelpText(
      'after',
      '\nExamples:\n' +
        '  conduct task start 7               Start task 7 (flip status to in_progress)\n' +
        '  conduct task done 7                Mark task 7 done (clear stamp file)\n' +
        '  conduct task status                Show rows for the execution child\n' +
        '  conduct task start rem-fr10-1      Start task with alphanumeric id\n',
    );
  program
    .command('prd-policy-revise')
    .description('Interactively supersede one recorded automatic policy decision')
    .requiredOption('--feature <slug>')
    .requiredOption('--decision <id>')
    .requiredOption('--revision <n>')
    .requiredOption('--outcome <accept|refuse>')
    .requiredOption('--rationale <text>');

  // Evidence subcommand. The `judge` sub-subcommand (semantic attribution
  // citation-judge GATING) was removed in feature #773 Task 12 — per-task
  // commit-stamping is now telemetry only (see attribution-audit.ts's
  // non-blocking spot-audit). Declared here (guide-only) so `--help` still
  // lists it and reports removal via `dispatchEvidence`'s guide branch.
  program
    .command('evidence')
    .description('Semantic attribution evidence gate (judge command removed — see spot-audit telemetry)');

  program
    .command('build-tail [worktree]')
    .description('Render a deterministic build task/remediation/closeout timing rollup');

  // These commands are invoked by the engine and its hooks before normal CLI
  // bootstrapping. They remain declared so Commander can provide their own
  // help, but stay out of the operator-facing command reference.
  for (const command of [
    'scoped-run',
    'halt-clear',
    'missing-reseal-reason',
    'test-suite',
    'finish-record',
    'manual-test-record',
    'derive-feedback',
    'github-boundary-audit',
    'github-operation',
    'scope-check',
    'task-membership-check',
    'round-stamp',
    'stack-commit-guard',
  ]) {
    program.command(command, { hidden: true });
  }

  // Operator-directed commands dispatch before normal CLI bootstrapping in
  // index.ts. They are declarations only: Commander owns their help surface,
  // while the existing pre-dispatch detectors retain runtime ownership.
  program
    .command('shipped-record')
    .description('Write the shipped record that prevents a completed feature from being re-dispatched')
    .requiredOption('--slug <slug>', 'Feature worktree slug')
    .requiredOption('--pr <url>', 'Implementation pull request URL, or local');
  program
    .command('docs-prune')
    .description('Open a reviewed PR that prunes transient DECIDE artifacts for shipped features');
  program
    .command('transcripts <slug>')
    .description('Inspect retained self-host provider transcripts for a feature')
    .option('--show <capture>', 'Print the final assistant message from one retained capture');
  program.command('kpi').description('Report delivery metrics from committed shipped records');
  const memory = program.command('memory').description('Set up or migrate the project memory store');
  memory.command('setup [dir]').description('Create or migrate the memory store for this project directory');
  const brain = program.command('brain').description('Manage the background intake supervisor');
  brain.command('start').description('Start the background intake supervisor');
  brain.command('stop').description('Stop the background intake supervisor');
  brain.command('status').description('Show background intake supervisor status');
  program
    .command('intake-loop')
    .description('Run one intake pass or continuously poll configured intake sources')
    .option('--continuous', 'Poll continuously')
    .option('--once', 'Run one intake pass')
    .option('--interval-ms <milliseconds>', 'Polling interval in milliseconds');
  program
    .command('render-diagrams [files...]')
    .description('Render Mermaid diagrams in Markdown artifacts')
    .option('--check', 'Parse-check diagrams without rendering');
  program.command('build-auth-status').description('Report the daemon build-auth mode and token health');
  const shipmentEvidence = program
    .command('shipment-evidence')
    .description('Check or reconcile shipped-record evidence for implementation pull requests')
    .requiredOption('--pr <url>', 'Implementation pull request URL')
    .option('--event <path>', 'Pull-request event metadata path');
  shipmentEvidence
    .command('reconcile')
    .description('Publish a missing shipped record for an implementation pull request')
    .requiredOption('--pr <url>', 'Implementation pull request URL')
    .requiredOption('--shipped <date>', 'Shipment date in YYYY-MM-DD format');
  shipmentEvidence
    .command('audit')
    .description('Audit shipped-record evidence for every pull request')
    .option('--report <path>', 'Audit report output path');

  // Operator review-history recovery. Dispatch lives in index.ts
  // (detectReviewHistoryRestartCommand); declared here so `--help` documents it.
  program
    .command('review-history')
    .description('Recover a reviewer gate halted on unavailable review history')
    .command('restart')
    .description('Authorize one fresh review of a blocked gate; enforcement records must be restored first')
    .requiredOption('--feature <slug>', 'Feature worktree slug')
    .requiredOption('--gate <gate>', 'Blocked gate: prd_audit | architecture_review_as_built')
    .requiredOption('--fault <token>', 'Fault token named by the review_history_unavailable halt')
    .requiredOption('--rationale <text>', 'Operator rationale recorded with the authorization');

  // Operator budget recovery. Dispatch lives in index.ts
  // (detectKickbackBudgetCommand); declared here so `--help` documents it.
  program
    .command('kickback-budget <action>')
    .description("Inspect, raise or reset a halted feature's kickback budget (action: inspect | raise | reset)")
    .option('--feature <slug>', 'Feature worktree slug')
    .option(
      '--gate <gate>',
      `Gate to adjust (${kickbackBudgetActionsForFlag('--gate').join(' and ')} only): ${KICKBACK_BUDGET_GATES.join(' | ')} (restack requires --child)`,
    )
    .option('--child <k>', 'Child id; for restack, the originating child named by the cascade-cap halt')
    .option(
      '--by <n>',
      `Positive amount to raise the limit by (${kickbackBudgetActionsForFlag('--by').join(' and ')} only)`,
    )
    .option('--rationale <text>', `Operator rationale (${kickbackBudgetActionsForFlag('--rationale').join(' and ')})`)
    .option('--format <format>', 'Output format: human | json');

  const stack = program.command('stack').description('Operate on a stacked feature');
  stack
    .command('land')
    .description('Open an operator-owned landing on a closed stack child')
    .requiredOption('--slug <slug>', 'Feature worktree slug')
    .requiredOption('--child <n>', 'Closed child to host the landing')
    .option('--carry <n>', 'Closed child with post-closure commits to carry')
    .requiredOption('--reason <text>', 'Reason for the landing');
  stack
    .command('owners')
    .description('Report which stack children introduced paths')
    .requiredOption('--slug <slug>', 'Feature worktree slug')
    .option('--path <path>', 'Path to inspect (repeatable)')
    .option('--diff <range>', 'Git range whose changed paths to inspect');
  stack
    .command('rounds')
    .description('Inspect routed rounds or close a superseded audit round')
    .requiredOption('--slug <slug>', 'Feature worktree slug')
    .option('--close <round>', 'Superseded audit round to close')
    .option('--reason <text>', 'Operator reason required with --close');
  stack
    .command('restack-resolve')
    .description('Record an operator-resolved restack conflict and resume the stack')
    .requiredOption('--slug <slug>', 'Feature worktree slug')
    .requiredOption('--child <n>', 'Conflicted stack child')
    .option('--tip <sha>', 'Resolved linear commit tip')
    .option('--decision <answer>', 'Operator decision for the resolver');

  const buildReview = program
    .command('build-review')
    .description('Inspect current build-review results without starting a pipeline');
  buildReview
    .command('findings')
    .description('Render current findings for a feature worktree')
    .requiredOption('--feature <slug>', 'Feature worktree slug')
    .option('--child <child>', 'Child review-state scope')
    .option('--json', 'Render machine-readable JSON');
  buildReview
    .command('accept')
    .description('Accept one exact current finding from an interactive terminal')
    .requiredOption('--feature <slug>', 'Feature worktree slug')
    .option('--child <child>', 'Child review-state scope')
    .requiredOption('--lap <lap>', 'Current inspected lap identity')
    .requiredOption('--finding <id>', 'Exact canonical finding identifier')
    .requiredOption('--rationale <text>', 'Non-empty operator rationale');
  buildReview
    .command('resolve-case')
    .description('Resolve one open remediation case from an interactive terminal')
    .requiredOption('--feature <slug>', 'Feature worktree slug')
    .option('--child <child>', 'Child case-store scope')
    .requiredOption('--case <id>', 'Open remediation case identifier')
    .requiredOption('--rationale <text>', 'Non-empty operator rationale');
  buildReview
    .command('record-reduced-coverage')
    .description('Record an operator reduced-coverage decision from an interactive terminal')
    .requiredOption('--feature <slug>', 'Feature worktree slug')
    .option('--child <child>', 'Stacked child whose current lap and allowance are checked')
    .requiredOption('--lap <lap>', 'Current inspected lap identity')
    .requiredOption('--rubric <rubric>', 'Mechanically failed rubric')
    .requiredOption('--rationale <text>', 'Non-empty operator rationale');

  // ai-conductor:session-command-context=operator-only
  const doneWhen = program.command('done-when').description('Operator-only done-when citation decisions');
  doneWhen
    .command('accept')
    .description('Accept one refused citation after operator review')
    .requiredOption('--feature <slug>', 'Feature worktree slug')
    .requiredOption('--task <id>', 'Task identifier')
    .requiredOption('--check <n>', 'Done-when check number')
    .requiredOption('--reason <text>', 'Non-empty operator reason');
  // /ai-conductor:session-command-context

  // Halt-issues subcommand (halt-monitor filed issues sweep). NON-INTERACTIVE:
  // dispatched by index.ts before the pipeline boots. Orchestrates the sweep
  // pipeline for processing filed halt-monitor issues. Declared here so `--help`
  // lists it and its options alongside the other subcommands.
  program
    .command('halt-issues')
    .description('Orchestrate halt-monitor filed issues processing')
    .command('sweep')
    .description('Parse, stamp, resolve, and close halt-monitor filed issues')
    .option('--dry-run', 'Run without writing to ledger')
    .option('--repo-dir <dir>', 'Repository directory (target for file searches)')
    .option('--monitor-log <path>', 'Path to monitor.log file')
    .option('--ledger <path>', 'Path to ledger.json file')
    .option('--gh-repo <repo>', 'GitHub repository (owner/name)');

  // Overlap-scan subcommand (#523, Task 7). NON-INTERACTIVE: a standalone,
  // advisory DECIDE-time scan for unmerged sibling `spec/*` work that touches
  // the same candidate files as this feature, plus any open blockers on the
  // linked source-ref. Dispatched in index.ts (detectOverlapScanCommand)
  // before the pipeline boots; declared here so `--help` lists it. Never
  // blocks — always exits 0.
  program
    .command('overlap-scan')
    .description(
      'Advisory scan for unmerged sibling-branch overlap on candidate files, plus open blockers on the source ref',
    )
    .option('--files <list>', 'Comma-separated candidate file paths to check for overlap')
    .option('--source-ref <ref>', 'Linked issue ref (owner/repo#N) to sweep for open blockers')
    .option('--base <ref>', 'Base branch to diff sibling branches against (default: origin default branch)')
    .option('--cwd <dir>', 'Repository directory to run the scan in (default: process.cwd())');

  // Plan protected-target scan (Task 6). NON-INTERACTIVE: dispatched in
  // index.ts before the pipeline boots. It reads the named plan only, reports
  // every task/path violation, and exits non-zero when one is found.
  program
    .command('plan-protected-targets <path>')
    .description('Blocking scan for plan tasks that target another feature’s protected artifact');

  // Reseal is an operator-driven, non-interactive command. It is declared here
  // for discoverability; index.ts adds its pre-boot dispatch separately.
  program
    .command('reseal')
    .description('Re-fingerprint named protected DECIDE artifacts after operator review')
    .requiredOption('--slug <slug>', 'Feature worktree slug')
    .requiredOption('--path <path>', 'Protected artifact path to reseal (repeatable)')
    .requiredOption('--reason <reason>', 'Operator rationale for the reseal')
    .option('--clear-halt', 'Clear a resolved protected-artifact halt after resealing');

  program
    .command('rewind')
    .description('Return a halted feature to an earlier step')
    .requiredOption('--to <step>', 'Earlier step to resume from')
    .option('--child <n>', 'Closed child to rewind')
    .option('--reason <text>', 'Reason for rewinding a closed child');

  registerCommands(program);

  // Daemon subcommand (Phase 6; promoted from the `--daemon` flag). NON-INTERACTIVE:
  // dispatched by index.ts before the pipeline boots. The bare `daemon` RUNS the
  // daemon (detectDaemonCommand); `daemon status` / `daemon logs` / `daemon stories-refs` are read-only
  // observability sub-subcommands (detectDaemonObserveCommand). Declared here so
  // `--help` lists them and their options alongside the other subcommands.
  const daemon = program
    .command('daemon')
    .description(
      'Daemon mode: drain the backlog of features with existing stories+plan, each in its own worktree, opening a PR on finish',
    )
    .option('--concurrency <n>', 'Parallel workers in daemon mode', '1')
    .option('--max-items <n>', 'Stop daemon after this many features (default: drain backlog once)')
    .option(
      '--continuous',
      'Keep idle-polling for new features instead of draining once and exiting (honors --max-* ceilings)',
    )
    .option('--max-cost <tokens>', 'Ceiling: stop starting features after this many total output tokens')
    .option('--max-runtime <seconds>', 'Ceiling: stop starting features after this much wall-clock time')
    .option(
      '--idle-poll <seconds>',
      'Continuous mode: seconds to wait between polls when the backlog is empty',
      String(DEFAULT_IDLE_POLL_SECONDS),
    )
    .option('--max-idle-polls <n>', 'Continuous mode: stop after this many consecutive empty polls')
    .option('--no-watch', 'Disable filesystem watching for new features')
    .option('--completed', 'Show completed features in daemon status output')
    .option('--all', 'Show all features, including completed features, in daemon status output');
  // Read-only observability sub-subcommands.
  daemon
    .command('status')
    .description("Show each registered repo's daemon liveness (running/stale/stopped) and last activity");
  daemon
    .command('logs')
    .description("Print or follow a repo's .daemon/daemon.log")
    .option('--repo <path>', 'Target repo (default: current directory; also accepts --repo=<path>)')
    .option('-f, --follow', 'Stream new log lines (tail -f); single repo only')
    .option('-n, --lines <n>', 'Show the last n log lines')
    .option('--all', 'Show logs for every registered repo');
  daemon
    .command('stories-refs')
    .description('Report committed plans whose Stories references cannot resolve')
    .option('--repo <path>', 'Target repo (default: current directory; also accepts --repo=<path>)');
  // Filesystem-direct, pre-boot park/unpark verbs (detectDaemonParkCommand) —
  // no daemon/supervisor startup required. Declared here ONLY so `--help`
  // documents them; commander never actually dispatches them (index.ts checks
  // detectDaemonParkCommand before the pipeline boots).
  daemon.command('park <slug>').description('Halt this feature: it will not be dispatched or re-kicked until unparked');
  daemon.command('unpark <slug>').description('Resume dispatch and re-kick for this feature');
  // Pane foreground wrappers invoke this short-lived writer after their daemon
  // child exits. index.ts dispatches it before Commander boots; declaring it
  // here keeps the daemon help surface synchronized with that dispatcher.
  daemon
    .command('exit-witness')
    .description('Record a daemon child exit status for supervisor recovery')
    .requiredOption('--pid <pid>', 'Exited daemon process ID')
    .requiredOption('--status <status>', 'Exited daemon process status');
  daemon
    .command('reclaim-worktree <slug>')
    .description('Remove exactly one named, quiescent retained feature worktree');
  // Management verbs — including the pre-boot-dispatched pause/resume controls — route
  // to the tmux Supervisor port (detectDaemonSupervisorCommand), dispatched in index.ts
  // before the pipeline boots. Declared here ONLY so `--help` documents them;
  // commander never actually dispatches them.
  daemon
    .command('start')
    .description('Start the tmux-supervised daemon for this repo; auto-attaches read-only unless -D')
    .option(
      '-D, --detach',
      'Start detached: do not auto-attach to the tmux session (default attaches when interactive)',
    )
    .option(
      '--attach-into <target>',
      "Deliver the attach into an already-open tmux pane elsewhere (session, session:window, or session:window.pane) instead of this process's own terminal",
    );
  daemon.command('stop').description("Stop this repo's tmux-supervised daemon");
  daemon
    .command('restart [repos...]')
    .description("Restart this repo's tmux-supervised daemon; bare repo names select a named subset")
    .option('--all', 'Act on every registered repo');
  daemon
    .command('pause [repos...]')
    .description(
      'Pause dispatch by writing the pause marker; bare repo names select a named subset; running work finishes',
    )
    .option('--all', 'Act on every registered repo');
  daemon
    .command('resume [repos...]')
    .description('Resume dispatch by clearing the pause marker; bare repo names select a named subset')
    .option('--all', 'Act on every registered repo');
  daemon
    .command('connect')
    .description("Attach READ-ONLY to this repo's daemon tmux session (Ctrl-b d to detach)")
    .option('--write', 'Attach read-write instead of read-only (same as `daemon debug`)')
    .option(
      '--attach-into <target>',
      "Deliver the attach into an already-open tmux pane elsewhere (session, session:window, or session:window.pane) instead of this process's own terminal",
    );
  daemon
    .command('debug')
    .description("Attach READ-WRITE to this repo's daemon tmux session (Ctrl-b d to detach)")
    .option(
      '--attach-into <target>',
      "Deliver the attach into an already-open tmux pane elsewhere (session, session:window, or session:window.pane) instead of this process's own terminal",
    );

  return program;
}

/** Commander stores its `{ hidden: true }` declaration on this runtime field. */
function isHiddenCommand(command: Command): boolean {
  return (command as Command & { _hidden?: boolean })._hidden === true;
}

/**
 * Render a SINGLE, root-level help document that recurses through every command
 * and sub-subcommand — so `ai-conductor --help` is a complete reference (each command's
 * options + nested subcommands), not just a top-level name list. Commander only
 * renders one level per `helpInformation()`; this walks the tree depth-first and
 * appends a titled section per command (skipping the auto-generated `help`).
 */
export function renderFullHelp(program: Command = createProgram()): string {
  const sections: string[] = [program.helpInformation().trimEnd()];
  const rule = '─'.repeat(72);

  const walk = (cmd: Command, path: string[]): void => {
    for (const sub of cmd.commands) {
      if (sub.name() === 'help' || isHiddenCommand(sub)) continue; // commander's auto `help [command]`
      const fullPath = ['ai-conductor', ...path, sub.name()].join(' ');
      sections.push(`${rule}\n${fullPath}\n${rule}\n${sub.helpInformation().trimEnd()}`);
      walk(sub, [...path, sub.name()]);
    }
  };
  walk(program, []);

  return sections.join('\n\n') + '\n';
}

/**
 * Render help for the `daemon` command subtree only — the run flags plus every
 * sub-verb (status/logs + the tmux management verbs). Used by index.ts to answer
 * `ai-conductor daemon --help` WITHOUT falling through to detectDaemonCommand (which
 * would treat `--help` as an unknown flag and LAUNCH a daemon run).
 */
export function renderDaemonHelp(program: Command = createProgram()): string {
  const daemon = program.commands.find((c) => c.name() === 'daemon');
  if (!daemon) return '';
  const rule = '─'.repeat(72);
  const sections = [daemon.helpInformation().trimEnd()];
  for (const sub of daemon.commands) {
    if (sub.name() === 'help' || isHiddenCommand(sub)) continue; // commander's auto `help [command]`
    sections.push(`${rule}\nai-conductor daemon ${sub.name()}\n${rule}\n${sub.helpInformation().trimEnd()}`);
  }
  return sections.join('\n\n') + '\n';
}

export function parseArgs(argv: string[]): CLIOptions {
  const program = createBaseProgram();
  program.exitOverride();
  program.parse(argv);

  const opts = program.opts();
  const featureDesc = program.args[0];

  const view: ViewMode = opts.view === 'focus' || opts.view === 'log' ? opts.view : 'full';

  if (opts.effort !== undefined && !VALID_EFFORT_LEVELS.includes(opts.effort)) {
    throw new Error(`Invalid --effort "${opts.effort}". Valid levels: ${VALID_EFFORT_LEVELS.join(', ')}`);
  }

  const result: CLIOptions = {
    featureDesc,
    resume: opts.resume ?? false,
    fresh: opts.fresh ?? false,
    auto: opts.auto ?? false,
    status: opts.status ?? false,
    from: opts.from,
    cleanup: opts.cleanup ?? false,
    reset: opts.reset ?? false,
    cooldown: parseInt(opts.cooldown ?? '10', 10),
    model: opts.model,
    effort: opts.effort as EffortLevel | undefined,
    view,
    tailLines: parseInt(opts.tailLines ?? '20', 10),
    interactive: opts.interactive ?? false,
    diagnose: opts.diagnose ?? false,
    report: opts.report ?? false,
  };

  const hasStateFlag =
    result.resume ||
    result.status ||
    result.cleanup ||
    result.reset ||
    result.diagnose ||
    result.report ||
    !!result.from;
  if (!result.featureDesc && !hasStateFlag) {
    throw new Error('Feature description is required when no state flags are provided');
  }

  return result;
}
