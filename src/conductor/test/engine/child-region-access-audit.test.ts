// Covers: task:2, task:10.3, task:39, task:rem-prd-audit-11-r2
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ENGINE_ROOT = fileURLToPath(new URL('../../src/', import.meta.url));
const FLAT_REGION_ACCESSORS = new Set([
  'readAllVerdicts',
  'readVerdict',
  'writeVerdict',
  'readKickbackLedger',
  'updateKickbackLedger',
  'bumpKickbackGate',
]);
const CONDUCT_STATE_MUTATORS = new Set(['apply', 'applyBatch', 'applyCorrection', 'replace']);

type Classification = 'child-aware' | 'whole-feature-only';
type AllowlistEntry = { readonly site: string; readonly classification: Classification; readonly reason?: string };
type CallSite = { readonly site: string; readonly arguments: readonly string[]; readonly source: string };

/** A source-level manifest: a new reader/writer changes this count and must be reviewed. */
const EXPECTED_ACCESS_COUNTS: Readonly<Record<string, number>> = {
  'engine/build-review-cli.ts:readKickbackLedger': 2,
  'engine/conduct-state-store.ts:ConductStateStore.apply': 1,
  'engine/conduct-state-store.ts:ConductStateStore.applyBatch': 2,
  'engine/conductor.ts:ConductStateStore.apply': 1,
  'engine/conductor.ts:ConductStateStore.applyBatch': 2,
  'engine/conductor.ts:ConductStateStore.replace': 1,
  'engine/conductor.ts:readAllVerdicts': 3,
  'engine/conductor.ts:readKickbackLedger': 14,
  'engine/conductor.ts:readVerdict': 7,
  'engine/conductor.ts:updateKickbackLedger': 5,
  'engine/conductor.ts:writeVerdict': 3,
  'daemon-cli.ts:readVerdict': 1,
  'engine/daemon-observe-cli.ts:readKickbackLedger': 1,
  'engine/daemon-rekick.ts:readKickbackLedger': 3,
  'engine/finish-publication-production.ts:readAllVerdicts': 1,
  'engine/finish-publication-production.ts:readVerdict': 2,
  'engine/finish-record-cli.ts:ConductStateStore.apply': 1,
  'engine/gate-verdicts.ts:readVerdict': 3,
  'engine/gate-verdicts.ts:writeVerdict': 2,
  'engine/kickback-budget-cli.ts:readKickbackLedger': 7,
  'engine/kickback-ledger.ts:bumpKickbackGate': 2,
  'engine/kickback-ledger.ts:readKickbackLedger': 22,
  'engine/verified-repair.ts:readKickbackLedger': 1,
  'engine/verified-repair.ts:updateKickbackLedger': 1,
  'engine/rebase-transition.ts:ConductStateStore.applyBatch': 1,
  'engine/rebase-transition.ts:readVerdict': 7,
  'engine/rebase-transition.ts:updateKickbackLedger': 1,
  'engine/rebase-transition.ts:writeVerdict': 3,
  'engine/rebase.ts:readVerdict': 4,
  'engine/rebase.ts:writeVerdict': 4,
  'engine/remediation-caps.ts:readKickbackLedger': 3,
  'engine/restack/restack-transition.ts:readVerdict': 2,
  'engine/rewind.ts:ConductStateStore.applyBatch': 3,
  'engine/rewind.ts:ConductStateStore.applyCorrection': 1,
  'engine/routing/host-region-entry.ts:ConductStateStore.applyBatch': 3,
  'engine/routing/operator-round.ts:ConductStateStore.applyBatch': 1,
  'engine/routing/routed-exit.ts:writeVerdict': 1,
  'engine/routing/round-receipt.ts:readKickbackLedger': 2,
  'engine/routing/round-receipt.ts:updateKickbackLedger': 2,
  'engine/state.ts:ConductStateStore.apply': 3,
  'engine/state.ts:ConductStateStore.applyBatch': 2,
  'engine/state.ts:ConductStateStore.applyCorrection': 1,
  'engine/state.ts:ConductStateStore.replace': 2,
};

/**
 * `conductor.ts` owns both a whole-feature `prd_audit` reconciliation write
 * and a region-sensitive completion write.  Keep their classifications at
 * call-site granularity: adding a second write must be an explicit decision,
 * and the region-sensitive one must carry the cursor-selected child.
 */
const CONDUCTOR_WRITE_VERDICT_CLASSIFICATIONS: Readonly<Record<string, Classification>> = {
  prd_audit: 'whole-feature-only',
  build_review: 'child-aware',
  'current-step': 'child-aware',
};

/**
 * Restack reaches the legacy flat-region APIs only through these named,
 * child-scoped call sites. Keep these separate from the feature-wide
 * allowlist: each is a deliberate routing decision, not a blanket exemption
 * for the restack directory.
 */
const RESTACK_REGION_ACCESS_CLASSIFICATIONS: Readonly<Record<string, Classification>> = {
  'engine/daemon-rekick.ts:readKickbackLedger(path)': 'whole-feature-only',
  'engine/daemon-rekick.ts:readKickbackLedger(path,executionChild)': 'child-aware',
  'engine/daemon-rekick.ts:readKickbackLedger(path,cursorChild)': 'child-aware',
  'engine/restack/restack-transition.ts:readVerdict(worktree,gate,range.child)': 'child-aware',
  'engine/restack/restack-transition.ts:readVerdict(options.worktree,gate,range.child)': 'child-aware',
};

/**
 * These writers do not call a flat-region accessor directly: transition
 * delegates verdict/state writes to the rebase transition, cascade-cap writes
 * a per-child durable ref, and re-kick supplies the child-scoped ledger input.
 * Pin them individually so a future broad writer cannot hide behind a path
 * wildcard.
 */
const RESTACK_WRITER_MANIFEST = {
  'engine/restack/restack-transition.ts': ['applyDecision', 'options.activeChild', 'leaf.child'],
  'engine/restack/cascade-cap.ts': ['updateCascadeLimit', 'cascadeUpdateLines', 'String(child)'],
  'engine/daemon-rekick.ts': ['readKickbackLedger(path, executionChild)', 'readKickbackLedger(path, cursorChild)'],
} as const;

const PENDING_CHILD_WIRING: readonly string[] = [];

async function sourceFiles(root: string, relative = ''): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const nextRelative = relative === '' ? entry.name : `${relative}/${entry.name}`;
    const path = `${root}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [nestedPath, source] of await sourceFiles(path, nextRelative)) files.set(nestedPath, source);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.set(nextRelative, await readFile(path, 'utf8'));
    }
  }
  return files;
}

function callSiteName(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression) && FLAT_REGION_ACCESSORS.has(expression.text)) return expression.text;
  if (!ts.isPropertyAccessExpression(expression) || !CONDUCT_STATE_MUTATORS.has(expression.name.text)) return undefined;
  const receiver = expression.expression.getText();
  if (
    expression.name.text === 'applyBatch' ||
    /^(this\.stateStore|options\.stateStore|stateStore|store|resolved|resolveStateStore\(|createFilesystemConductStateStore\(|storeFor\()/.test(
      receiver,
    )
  ) {
    return `ConductStateStore.${expression.name.text}`;
  }
  return undefined;
}

function collectCallSites(files: ReadonlyMap<string, string>): CallSite[] {
  const sites: CallSite[] = [];
  for (const [path, contents] of files) {
    const source = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const name = callSiteName(node.expression);
        if (name) {
          const location = source.getLineAndCharacterOfPosition(node.expression.getStart(source));
          sites.push({
            site: `${path}:${location.line + 1}:${name}`,
            arguments: node.arguments.map((argument) => argument.getText(source)),
            source: contents,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return sites.sort(({ site: left }, { site: right }) => left.localeCompare(right));
}

function accessKey(site: string): string {
  const [path, _line, accessor] = site.split(':');
  return `${path}:${accessor}`;
}

function conductorWriteVerdictIdentity(args: readonly string[]): string | undefined {
  const step = args[1]?.replace(/\s+/g, '');
  if (step === "'prd_audit'" || step === '"prd_audit"') return 'prd_audit';
  if (step === "'build_review'" || step === '"build_review"') return 'build_review';
  if (step === 'step.name') return 'current-step';
  return undefined;
}

/**
 * Restack's deliberately routed reads are identified by their argument shape,
 * not a source line.  Insertions in an unrelated path must not erase a
 * classification, while a changed child argument remains a new audit site.
 */
function restackAccessIdentity({ site, arguments: args }: CallSite): string {
  const [path, _line, accessor] = site.split(':');
  return `${path}:${accessor}(${args.map((argument) => argument.replace(/\s+/g, '')).join(',')})`;
}

/**
 * Feature-wide rebase, re-kick, and pure in-memory ledger accesses have no
 * child path.  Classify by path, operation, and gate rather than source line:
 * harmless insertions must not turn a known whole-feature access into an
 * unlabelled child-aware one.
 */
function isWholeFeatureOnly(call: CallSite): boolean {
  const { site, arguments: args } = call;
  const [path, _line, accessor] = site.split(':');
  const gate = args[1]?.replace(/\s+/g, '');
  return (
    (path === 'engine/daemon-rekick.ts' &&
      RESTACK_REGION_ACCESS_CLASSIFICATIONS[restackAccessIdentity(call)] === 'whole-feature-only') ||
    ((path === 'engine/rebase-transition.ts' || path === 'engine/rebase.ts') &&
      (accessor === 'readVerdict' || accessor === 'writeVerdict') &&
      (gate === "'rebase'" || gate === "'coverage_binding'")) ||
    (path === 'engine/routing/routed-exit.ts' && accessor === 'writeVerdict') ||
    (path === 'engine/kickback-ledger.ts' && accessor === 'bumpKickbackGate') ||
    (path === 'engine/verified-repair.ts' &&
      (accessor === 'readKickbackLedger' || accessor === 'updateKickbackLedger') &&
      args[0]?.replace(/\s+/g, '') === 'projectRoot')
  );
}

function childArgumentCarriesActiveRegionChild({ arguments: args, source }: CallSite): boolean {
  const childArgument = args[3];
  if (childArgument === undefined) return false;
  if (childArgument.includes('this.activeRegionChild')) return true;
  if (!/^[A-Za-z_$][\w$]*$/.test(childArgument)) return false;
  const binding = new RegExp(`\\b(?:const|let)\\s+${childArgument}\\s*=\\s*([\\s\\S]*?);`).exec(source);
  return binding?.[1]?.includes('this.activeRegionChild') === true;
}

function audit(files: ReadonlyMap<string, string>): readonly AllowlistEntry[] {
  const calls = collectCallSites(files);
  const sites = calls.map(({ site }) => site);
  const counts = Object.fromEntries(Object.entries(EXPECTED_ACCESS_COUNTS).map(([key]) => [key, 0])) as Record<
    string,
    number
  >;
  const unexpected: string[] = [];
  for (const site of sites) {
    const key = accessKey(site);
    if (counts[key] === undefined) unexpected.push(site);
    else counts[key]++;
  }
  const drift = Object.entries(EXPECTED_ACCESS_COUNTS)
    .filter(([key, expected]) => counts[key] !== expected)
    .map(([key, expected]) => `${key} expected ${expected}, got ${counts[key] ?? 0}`);
  if (unexpected.length > 0 || drift.length > 0) {
    throw new Error(
      `unallowlisted flat-region access sites: ${unexpected.join(', ') || 'none'}\naccess manifest drift: ${drift.join(', ') || 'none'}`,
    );
  }
  const conductorWriteVerdicts = calls
    .filter(({ site }) => site.startsWith('engine/conductor.ts:') && site.endsWith(':writeVerdict'))
    .map((call) => ({ ...call, identity: conductorWriteVerdictIdentity(call.arguments) }));
  const unclassifiedConductorWrites = conductorWriteVerdicts
    .filter(({ identity }) => identity === undefined || CONDUCTOR_WRITE_VERDICT_CLASSIFICATIONS[identity] === undefined)
    .map(({ site }) => site);
  const conductorWriteClassificationCountDrift = Object.keys(CONDUCTOR_WRITE_VERDICT_CLASSIFICATIONS)
    .map((identity) => ({
      identity,
      count: conductorWriteVerdicts.filter((call) => call.identity === identity).length,
    }))
    .filter(({ count }) => count !== 1)
    .map(({ identity, count }) => `${identity} expected 1, got ${count}`);
  const activeRegionWritesMissingChild = conductorWriteVerdicts
    .filter(
      ({ identity, ...call }) =>
        CONDUCTOR_WRITE_VERDICT_CLASSIFICATIONS[identity ?? ''] === 'child-aware' &&
        !childArgumentCarriesActiveRegionChild(call),
    )
    .map(({ site }) => site);
  if (
    unclassifiedConductorWrites.length > 0 ||
    conductorWriteClassificationCountDrift.length > 0 ||
    activeRegionWritesMissingChild.length > 0
  ) {
    throw new Error(
      [
        `unclassified conductor writeVerdict sites: ${unclassifiedConductorWrites.join(', ') || 'none'}`,
        `conductor writeVerdict classification count drift: ${conductorWriteClassificationCountDrift.join(', ') || 'none'}`,
        `active-region conductor writeVerdict sites missing child: ${activeRegionWritesMissingChild.join(', ') || 'none'}`,
      ].join('\n'),
    );
  }
  const restackAccesses = calls.filter(({ site }) => {
    const path = site.split(':', 1)[0] ?? '';
    return (
      (path === 'engine/daemon-rekick.ts' || path.startsWith('engine/restack/')) &&
      FLAT_REGION_ACCESSORS.has(site.split(':').at(-1) ?? '')
    );
  });
  const unclassifiedRestackAccesses = restackAccesses
    .filter((call) => RESTACK_REGION_ACCESS_CLASSIFICATIONS[restackAccessIdentity(call)] === undefined)
    .map(({ site }) => site);
  if (unclassifiedRestackAccesses.length > 0) {
    throw new Error(`unclassified restack region access sites: ${unclassifiedRestackAccesses.join(', ')}`);
  }
  return calls.map((call) =>
    isWholeFeatureOnly(call)
      ? {
          site: call.site,
          classification: 'whole-feature-only' as const,
          reason: 'This access is deliberately whole-feature scoped.',
        }
      : {
          site: call.site,
          classification:
            RESTACK_REGION_ACCESS_CLASSIFICATIONS[restackAccessIdentity(call)] ?? ('child-aware' as const),
        },
  );
}

describe('child-region flat-access audit', () => {
  // Covers: task:2
  it('classifies the verified repair baseline reader as a stable whole-feature access', async () => {
    const entries = audit(await sourceFiles(ENGINE_ROOT));
    expect(
      entries.filter(
        (entry) => entry.site.endsWith(':readKickbackLedger') && entry.site.startsWith('engine/verified-repair.ts:'),
      ),
    ).toEqual([
      expect.objectContaining({
        classification: 'whole-feature-only',
        reason: 'This access is deliberately whole-feature scoped.',
      }),
    ]);
  });

  // Covers: task:2
  it('rejects an additional unclassified ledger reader', () => {
    const fixture = new Map([
      [
        'engine/future.ts',
        "import { readKickbackLedger } from './kickback-ledger.js';\nexport async function future(root: string) { return readKickbackLedger(root); }",
      ],
    ]);
    expect(() => audit(fixture)).toThrow('engine/future.ts:2:readKickbackLedger');
  });

  it('requires every current flat-region reader and writer to be classified', async () => {
    const entries = audit(await sourceFiles(ENGINE_ROOT));
    expect(entries).toHaveLength(Object.values(EXPECTED_ACCESS_COUNTS).reduce((total, count) => total + count, 0));
    expect(entries.filter((entry) => entry.classification === 'whole-feature-only' && !entry.reason?.trim())).toEqual(
      [],
    );
  });

  it('rejects an unallowlisted reader in an in-memory production source fixture', () => {
    const fixture = new Map([
      [
        'engine/future.ts',
        "import { readVerdict } from './gate-verdicts.js';\nexport async function future(root: string) { return readVerdict(root, 'build'); }",
      ],
    ]);
    expect(() => audit(fixture)).toThrow('engine/future.ts:2:readVerdict');
  });

  it('has no pending child wiring', () => {
    expect(PENDING_CHILD_WIRING).toEqual([]);
  });

  it('keeps each restack writer deliberately classified without a wildcard', async () => {
    const files = await sourceFiles(ENGINE_ROOT);
    for (const [path, requiredSnippets] of Object.entries(RESTACK_WRITER_MANIFEST)) {
      const source = files.get(path);
      expect(source, `missing restack writer ${path}`).toBeDefined();
      for (const snippet of requiredSnippets) expect(source).toContain(snippet);
    }
    expect(Object.keys(RESTACK_REGION_ACCESS_CLASSIFICATIONS)).toEqual([
      'engine/daemon-rekick.ts:readKickbackLedger(path)',
      'engine/daemon-rekick.ts:readKickbackLedger(path,executionChild)',
      'engine/daemon-rekick.ts:readKickbackLedger(path,cursorChild)',
      'engine/restack/restack-transition.ts:readVerdict(worktree,gate,range.child)',
      'engine/restack/restack-transition.ts:readVerdict(options.worktree,gate,range.child)',
    ]);
  });
});
