import { type Dirent, existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { LIVE_CHECKOUT_VOLATILE } from './live-boundary.js';

/** Result of determining whether a self-host build has filesystem containment. */
export type ContainmentVerdict =
  { readonly contained: true; readonly evidence: string } | { readonly contained: false; readonly reason: string };

/** Executes the isolated containment probe without coupling it to process spawning. */
export type ContainmentProbeRunner = (
  executable: string,
  args: readonly string[],
) => Promise<{
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}>;

const MAX_NODE_MODULES_DISCOVERY_DEPTH = 8;

function discoverNodeModules(liveCheckout: string): readonly string[] {
  const discovered: string[] = [];
  const prunedRoots = new Set(
    LIVE_CHECKOUT_VOLATILE.filter((path) => path.startsWith('.')).map((path) => path.split('/')[0]),
  );
  const pending: Array<{ readonly path: string; readonly depth: number }> = [{ path: liveCheckout, depth: 0 }];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;

    let entries: Dirent<string>[];
    try {
      entries = readdirSync(current.path, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory()) continue;
      const path = join(current.path, entry.name);
      if (entry.name === 'node_modules') {
        discovered.push(path);
        continue;
      }
      if (current.depth < MAX_NODE_MODULES_DISCOVERY_DEPTH && !prunedRoots.has(entry.name)) {
        pending.push({ path, depth: current.depth + 1 });
      }
    }
  }

  return discovered.sort((left, right) => left.localeCompare(right));
}

/**
 * Produces bwrap arguments that make the checkout read-only except for the
 * guard's volatile surface and installed dependency trees.
 */
export function deriveBindSet(liveCheckout: string, worktreeRoot: string): readonly string[] {
  const writablePaths = [
    ...new Set([
      worktreeRoot,
      ...LIVE_CHECKOUT_VOLATILE.map((path) => join(liveCheckout, path)).filter((path) => existsSync(path)),
      ...discoverNodeModules(liveCheckout),
    ]),
  ];

  return [
    '--dev-bind',
    '/',
    '/',
    '--unshare-pid',
    '--proc',
    '/proc',
    '--ro-bind',
    liveCheckout,
    liveCheckout,
    ...writablePaths.flatMap((path) => ['--bind', path, path]),
  ];
}

/**
 * The SHIP validators inspect product code but must never be able to alter it.
 * Keep this separate from `deriveBindSet`: that bind set deliberately leaves a
 * BUILD worktree writable, whereas this one is an execution boundary for a
 * validator.  Bubblewrap applies later binds last, so the evidence bind is
 * intentionally after the read-only worktree and Git binds.
 */
export function deriveShipValidatorBindSet(
  liveCheckout: string,
  worktreeRoot: string,
  writablePaths: readonly string[] = [],
): readonly string[] {
  const gitPointer = join(worktreeRoot, '.git');
  let gitPointerText = '';
  try {
    gitPointerText = existsSync(gitPointer) ? readFileSync(gitPointer, 'utf8').trim() : '';
  } catch {
    // A normal checkout has a .git directory rather than a linked-worktree
    // pointer. The worktree read-only bind below still protects that case.
  }
  const gitDirMatch = /^gitdir:\s*(.+)$/m.exec(gitPointerText);
  // Git writes absolute paths in linked-worktree `.git` pointer files.  Do
  // not join an absolute pointer below the worktree: that silently probes a
  // non-existent path and leaves the real per-worktree Git directory outside
  // the validator's read-only boundary.
  const gitDirPointer = gitDirMatch?.[1];
  const gitDir = gitDirPointer
    ? realpathSync(isAbsolute(gitDirPointer) ? gitDirPointer : join(worktreeRoot, gitDirPointer))
    : undefined;
  const commonDir =
    gitDir && existsSync(join(gitDir, 'commondir'))
      ? realpathSync(join(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim()))
      : undefined;
  const evidence = join(worktreeRoot, '.pipeline');
  const writable = [...new Set([evidence, ...writablePaths].filter(existsSync))];

  return [
    '--dev-bind',
    '/',
    '/',
    '--unshare-pid',
    '--proc',
    '/proc',
    // Validators can see the live checkout (for installed harness inputs), but
    // it is never their product checkout and must remain read-only.  This bind
    // precedes the feature worktree/Git binds so no volatile live-root path
    // re-opens either surface.
    '--ro-bind',
    liveCheckout,
    liveCheckout,
    '--ro-bind',
    worktreeRoot,
    worktreeRoot,
    // A linked-worktree's Git metadata is outside its product root.  Bind all
    // three surfaces explicitly so ref/index/config writes cannot escape via
    // the .git pointer or its shared common directory.
    ...(gitDir ? ['--ro-bind', gitDir, gitDir] : []),
    ...(commonDir ? ['--ro-bind', commonDir, commonDir] : []),
    ...writable.flatMap((path) => ['--bind', path, path]),
  ];
}

/** Wraps an invocation command in bubblewrap without changing its environment. */
export function wrapForContainment<TEnv>(
  command: { readonly executable: string; readonly args: readonly string[]; readonly env: TEnv },
  bindSet: readonly string[],
): {
  readonly executable: string;
  readonly args: readonly string[];
  readonly env: TEnv;
  readonly launcherArgCount: number;
} {
  return {
    executable: 'bwrap',
    args: [...bindSet, '--', command.executable, ...command.args],
    env: command.env,
    launcherArgCount: bindSet.length + 2,
  };
}

const CONTAINMENT_PROBE = [
  'if test -w "$1"; then printf "live-root-writable\\n"; else printf "live-root-not-writable\\n"; fi',
  'if test -w "$2"; then printf "worktree-writable\\n"; else printf "worktree-not-writable\\n"; fi',
  // Providers run their own filesystem sandbox inside this wrap (codex's
  // apply_patch helper, Claude Code's sandboxed bash). On hosts that deny an
  // unprivileged user namespace to an already-namespaced process, that nested
  // sandbox fails and the provider cannot write a single file — a contained
  // dispatch that makes zero progress. Prove nesting works before claiming
  // containment.
  'if bwrap --dev-bind / / -- true >/dev/null 2>&1;' +
    ' then printf "nested-sandbox-available\\n"; else printf "nested-sandbox-denied\\n"; fi',
].join('; ');

const SHIP_VALIDATOR_CONTAINMENT_PROBE = [
  // Do not infer protection from mount arguments.  Exercise both prohibited
  // surfaces from inside precisely the wrapper that will launch the provider.
  'if (printf validator-probe > "$1/.validator-product-write") 2>/dev/null; then rm -f "$1/.validator-product-write"; printf "product-write-allowed\\n"; else printf "product-write-refused\\n"; fi',
  'if git -C "$1" update-ref refs/conductor-validator-probe HEAD >/dev/null 2>&1; then git -C "$1" update-ref -d refs/conductor-validator-probe >/dev/null 2>&1; printf "git-write-allowed\\n"; else printf "git-write-refused\\n"; fi',
  'if (printf validator-probe > "$2/.validator-evidence-write") 2>/dev/null; then rm -f "$2/.validator-evidence-write"; printf "evidence-writable\\n"; else printf "evidence-not-writable\\n"; fi',
  'if (printf validator-probe > "$3/.validator-home-write") 2>/dev/null; then rm -f "$3/.validator-home-write"; printf "home-writable\\n"; else printf "home-not-writable\\n"; fi',
  'if (printf validator-probe > "$4/.validator-scratch-write") 2>/dev/null; then rm -f "$4/.validator-scratch-write"; printf "scratch-writable\\n"; else printf "scratch-not-writable\\n"; fi',
  'if (printf validator-probe > "$5/.validator-live-write") 2>/dev/null; then rm -f "$5/.validator-live-write"; printf "live-write-allowed\\n"; else printf "live-write-refused\\n"; fi',
  'if bwrap --dev-bind / / -- true >/dev/null 2>&1; then printf "nested-sandbox-available\\n"; else printf "nested-sandbox-denied\\n"; fi',
].join('; ');

function unavailableProbeFailure(error: unknown): ContainmentVerdict {
  const failure = error as Partial<{ code: unknown; message: unknown; stderr: unknown; timedOut: unknown }>;
  if (failure.code === 'ENOENT') {
    return { contained: false, reason: 'containment unavailable: bwrap not found' };
  }

  const detail =
    typeof failure.stderr === 'string' && failure.stderr.trim()
      ? failure.stderr.trim()
      : typeof failure.message === 'string' && failure.message.trim()
        ? failure.message.trim()
        : 'unknown probe failure';
  const timedOut = failure.timedOut === true || failure.code === 'ETIMEDOUT' || /timed out/i.test(detail);

  return {
    contained: false,
    reason: `containment unavailable: probe ${timedOut ? 'timed out' : 'failed'} — ${detail}`,
  };
}

/**
 * Verifies that the live checkout is read-only while the dispatched worktree
 * remains writable under the exact bind set that will wrap the child process.
 */
export async function probeContainment(
  bindSet: readonly string[],
  liveCheckout: string,
  worktreeRoot: string,
  runner: ContainmentProbeRunner,
): Promise<ContainmentVerdict> {
  let probe: Awaited<ReturnType<ContainmentProbeRunner>>;
  try {
    probe = await runner('bwrap', [
      ...bindSet,
      '--',
      '/bin/sh',
      '-c',
      CONTAINMENT_PROBE,
      'containment-probe',
      liveCheckout,
      worktreeRoot,
    ]);
  } catch (error) {
    return unavailableProbeFailure(error);
  }

  if (probe.exitCode !== 0) {
    return unavailableProbeFailure({
      message: `bwrap exited ${probe.exitCode}`,
      stderr: probe.stderr,
    });
  }

  const observations = probe.stdout.trim().split(/\s+/);
  const recognizedObservations = new Set([
    'live-root-writable',
    'live-root-not-writable',
    'worktree-writable',
    'worktree-not-writable',
    'nested-sandbox-available',
    'nested-sandbox-denied',
  ]);
  if (observations.some((observation) => !recognizedObservations.has(observation))) {
    return { contained: false, reason: 'containment unavailable: probe produced unparseable output' };
  }
  const proven = new Set(observations);

  if (proven.has('live-root-writable')) {
    return { contained: false, reason: `probe found ${liveCheckout} writable` };
  }
  if (proven.has('worktree-not-writable')) {
    return { contained: false, reason: `probe found ${worktreeRoot} not writable` };
  }
  if (!proven.has('live-root-not-writable')) {
    return { contained: false, reason: `probe did not prove ${liveCheckout} is not writable` };
  }
  if (!proven.has('worktree-writable')) {
    return { contained: false, reason: `probe did not prove ${worktreeRoot} is writable` };
  }
  if (proven.has('nested-sandbox-denied')) {
    return {
      contained: false,
      reason: 'containment unavailable: the wrap denies the provider its own nested sandbox namespace',
    };
  }
  if (!proven.has('nested-sandbox-available')) {
    return {
      contained: false,
      reason: 'containment unavailable: probe did not prove a nested provider sandbox is available',
    };
  }
  if (observations.length !== 3 || proven.size !== 3) {
    return { contained: false, reason: 'containment unavailable: probe produced unparseable output' };
  }

  return {
    contained: true,
    evidence: 'probe confirmed live-root-not-writable, worktree-writable, and nested-sandbox-available',
  };
}

/** Proves the validator-only boundary rather than trusting a generic wrap. */
export async function probeShipValidatorContainment(
  bindSet: readonly string[],
  liveCheckout: string,
  worktreeRootOrRunner: string | ContainmentProbeRunner,
  providerHome?: string,
  runtimeScratch?: string,
  suppliedRunner?: ContainmentProbeRunner,
): Promise<ContainmentVerdict> {
  // Retain the three-argument test seam while production always supplies the
  // full launch shape. The legacy seam cannot claim the new writable-home
  // guarantee; it is useful only for its historical parser tests.
  const legacy = typeof worktreeRootOrRunner === 'function';
  const worktreeRoot = legacy ? liveCheckout : worktreeRootOrRunner;
  const runner = legacy ? worktreeRootOrRunner : suppliedRunner;
  if (!runner) return { contained: false, reason: 'containment unavailable: validator probe runner is missing' };
  let probe: Awaited<ReturnType<ContainmentProbeRunner>>;
  try {
    probe = await runner('bwrap', [
      ...bindSet,
      '--',
      '/bin/sh',
      '-c',
      SHIP_VALIDATOR_CONTAINMENT_PROBE,
      'ship-validator-containment-probe',
      worktreeRoot,
      join(worktreeRoot, '.pipeline'),
      ...(legacy ? [] : [providerHome!, runtimeScratch!, liveCheckout]),
    ]);
  } catch (error) {
    return unavailableProbeFailure(error);
  }
  if (probe.exitCode !== 0) {
    return unavailableProbeFailure({ message: `bwrap exited ${probe.exitCode}`, stderr: probe.stderr });
  }
  const observations = probe.stdout.trim().split(/\s+/);
  const expected = new Set([
    'product-write-refused',
    'git-write-refused',
    'evidence-writable',
    'nested-sandbox-available',
    ...(legacy ? [] : ['home-writable', 'scratch-writable', 'live-write-refused']),
  ]);
  if (
    observations.length !== expected.size ||
    new Set(observations).size !== expected.size ||
    observations.some((item) => !expected.has(item))
  ) {
    return {
      contained: false,
      reason: 'containment unavailable: validator probe produced unparseable or incomplete output',
    };
  }
  return {
    contained: true,
    evidence:
      'probe confirmed product-write-refused, git-write-refused, evidence/home/scratch writable, live-write-refused, and nested-sandbox-available',
  };
}
