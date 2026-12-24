// Covers: task:1, task:rem-prd-audit-R1.1, task:rem-prd-audit-R1.2
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { parseChildId } from '../../../src/engine/child-context.js';
import { Conductor } from '../../../src/engine/conductor.js';
import { leafBranchFor } from '../../../src/engine/feature-branch-identity.js';
import { makeGitRunner } from '../../../src/engine/rebase.js';
import { admitRound } from '../../../src/engine/routing/round-admission.js';
import { createRouteRecord } from '../../../src/engine/routing/route-record-store.js';
import { closureRefFor, repairMarkerRefFor, routeRecordRefFor } from '../../../src/engine/routing/routing-refs.js';
import { parseRoundId } from '../../../src/engine/routing/route-types.js';
import { ALL_STEPS } from '../../../src/engine/steps.js';
import { ConductorEventEmitter } from '../../../src/ui/events.js';

const roots: string[] = [];
const hosts = [parseChildId(1)!, parseChildId(3)!, parseChildId(4)!] as const;
const leaf = hosts[2];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'leaf-dispatch-'));
  roots.push(root);
  const git = makeGitRunner(root);
  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'maintenance.auto', 'false']);
  await git(['config', 'gc.auto', '0']);
  await git(['config', 'user.email', 'leaf-dispatch@example.test']);
  await git(['config', 'user.name', 'Leaf dispatch']);
  await mkdir(join(root, '.docs', 'plans'), { recursive: true });
  await writeFile(join(root, '.gitignore'), '.pipeline/\n');
  await writeFile(join(root, '.docs', 'plans', 'demo.md'), '# Demo\n');
  await git(['add', '.gitignore', '.docs/plans/demo.md']);
  await git(['commit', '-qm', 'base']);

  for (const host of hosts.slice(0, -1)) {
    await git(['checkout', '-qb', `feat/c${host}/demo`]);
    await writeFile(join(root, `child-${host}.txt`), `${host}\n`);
    await git(['add', `child-${host}.txt`]);
    await git(['commit', '-qm', `closed child ${host}`]);
    const closure = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    await git(['update-ref', closureRefFor('demo', host), closure]);
  }
  await git(['checkout', '-qb', leafBranchFor('demo')]);
  await writeFile(join(root, 'leaf.txt'), 'leaf\n');
  await git(['add', 'leaf.txt']);
  await git(['commit', '-qm', 'leaf']);
  await mkdir(join(root, '.pipeline', 'children'), { recursive: true });
  await writeFile(
    join(root, '.pipeline', 'conduct-state.json'),
    JSON.stringify({
      ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
      feature_desc: 'demo',
      complexity_tier: 'S',
    }),
  );
  for (const host of hosts) {
    await mkdir(join(root, '.pipeline', 'children', String(host)), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'children', String(host), 'conduct-state.json'),
      JSON.stringify({
        acceptance_specs: 'done',
        build: 'pending',
        test_suite: 'pending',
        build_review: 'pending',
      }),
    );
  }
  return { root, git };
}

async function dispatchLeafRoutedHost(
  subject: Awaited<ReturnType<typeof fixture>>,
  host: (typeof hosts)[number],
  round: number,
): Promise<void> {
  const roundId = parseRoundId(`r${round}`)!;
  const created = await createRouteRecord(subject.root, 'demo', {
    roundId,
    kind: 'audit',
    sealedAuthored: 0,
    execution: 'leaf',
    items: [{ findingId: `finding-${host}`, kind: 'audit', owner: host, host, reason: 'leaf probe', fallback: [] }],
    allocation: { [host]: { remTaskIds: [], blockBodies: [] } },
  });
  if (created.kind !== 'created') throw new Error(`could not create route: ${created.kind}`);
  const admitted = await admitRound(subject.root, 'demo', created.record, host, { git: subject.git });
  if (admitted.kind !== 'admitted') throw new Error(`could not admit host ${host}: ${admitted.detail}`);

  let park = false;
  const conductor = new Conductor({
    projectRoot: subject.root,
    stateFilePath: join(subject.root, '.pipeline', 'conduct-state.json'),
    featureSlug: 'demo',
    fromStep: 'build',
    mode: 'auto',
    daemon: true,
    verifyArtifacts: false,
    config: {
      stacked_prs: { enabled: true, max_slices: 4, route_whole_feature_fixes: true, execute_audit_on_leaf: true },
    },
    events: new ConductorEventEmitter(),
    operatorParkBoundary: async () => park,
    childRegionLifecycle: {
      // The route and marker are real; this seam supplies the already-decoded
      // cursor so the probe stays focused on Conductor's region-entry boundary.
      resolveActiveChild: async () =>
        ({
          kind: 'repair-pending',
          child: host,
          position: leaf,
          isLeaf: host === leaf,
          branch: leafBranchFor('demo'),
          repairChildren: [host],
          routedRepair: { child: host, roundId, execution: 'leaf' },
        }) as never,
    },
    stepRunner: {
      run: async (step) => {
        expect(step).toBe('build');
        expect((await subject.git(['symbolic-ref', '--short', 'HEAD'])).stdout.trim()).toBe(leafBranchFor('demo'));
        park = true;
        return { success: true };
      },
    },
    acceptanceRedExec: async () => ({}) as never,
  });

  await conductor.run();
  await expect(
    readFile(join(subject.root, '.pipeline', 'children', String(host), 'conduct-state.json'), 'utf8').then(JSON.parse),
  ).resolves.toMatchObject({ build: 'done' });
  await subject.git(['update-ref', '-d', routeRecordRefFor('demo', roundId)]);
  await subject.git(['update-ref', '-d', repairMarkerRefFor('demo')]);
}

describe('leaf-routed host dispatch (real local Git)', () => {
  it('dispatches hosts 1, 3, and the leaf on the leaf branch with separate gate evidence and unchanged lower refs', async () => {
    const subject = await fixture();
    const lowerRefs = (
      await subject.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/feat/c*/demo'])
    ).stdout;

    for (const [index, host] of hosts.entries()) {
      await dispatchLeafRoutedHost(subject, host, index + 1);
      await expect(
        subject.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/feat/c*/demo']),
      ).resolves.toMatchObject({ stdout: lowerRefs });
    }
  });
});
