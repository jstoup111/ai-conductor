import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const engineRoot = join(root, 'src/engine');
const routeStore = join(engineRoot, 'routing/route-record-store.ts');

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map(async (entry) => {
        const file = join(directory, entry.name);
        if (entry.isDirectory()) return sourceFiles(file);
        return entry.isFile() && entry.name.endsWith('.ts') ? [file] : [];
      }),
    )
  ).flat();
}

function protectedRoutingRefWrites(source: string, fileName = 'fixture.ts'): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const writes: string[] = [];
  const isRoutingRefMutation = (node: ts.CallExpression): boolean =>
    node.arguments.some((argument) => {
      if (!ts.isArrayLiteralExpression(argument)) return false;
      const command = argument.elements.find(ts.isStringLiteral);
      if (command?.text === 'update-ref') return true;
      if (command?.text !== 'symbolic-ref') return false;
      // Deletes need only a name. Assignments also supply a target, and either
      // operand can be a helper call rather than a literal.
      const args = argument.elements.slice(argument.elements.indexOf(command) + 1);
      let operands = 0;
      for (const arg of args) {
        if (ts.isStringLiteral(arg) && arg.text.startsWith('-')) {
          if (arg.text === '--delete' || /^-q*dq*$/.test(arg.text)) return true;
          continue;
        }
        operands++;
      }
      return operands >= 2;
    });
  const enclosingFunctionText = (node: ts.Node): string => {
    let current: ts.Node | undefined = node;
    while (current !== undefined && !ts.isFunctionLike(current)) current = current.parent;
    return (current ?? node).getText(file);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isRoutingRefMutation(node)) {
      const text = node.getText(file);
      const functionText = enclosingFunctionText(node);
      if (
        functionText.includes('routeRecordRefFor(') ||
        functionText.includes('repairMarkerRefFor(') ||
        /refs\/conductor\/[^'"`]+\/(?:routes\/|repairing\b)/.exec(text)
      )
        writes.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return writes;
}

describe('routing ref writer fence', () => {
  it('rejects a fixture source file that writes a route record or repairing marker directly', () => {
    const source =
      "await git(['update-ref', 'refs/conductor/demo/routes/r1', next]);\nawait git(['update-ref', 'refs/conductor/demo/repairing', next]);";
    expect(protectedRoutingRefWrites(source, 'fixture-direct-routing-write.ts')).toHaveLength(2);
  });

  it('rejects a helper-derived routing write but allows an unrelated transaction', () => {
    const source = [
      "async function direct() { await git(['update-ref', routeRecordRefFor('demo', 'r1'), next]); }",
      'const applied = await restackTransactionBuilder.appliedTransactionLines(worktree, journal, git);',
      "await runGit(git, ['update-ref', '--stdin'], transaction(applied.lines));",
    ].join('\n');
    expect(protectedRoutingRefWrites(source, 'fixture-helper-derived-routing-write.ts')).toHaveLength(1);
  });

  it('does not mistake a symbolic-ref lookup for a routing write', () => {
    const source =
      "async function inspect() { await git(['symbolic-ref', '-q', 'HEAD']); return routeRecordRefFor('demo', 'r1'); }";
    expect(protectedRoutingRefWrites(source, 'fixture-symbolic-ref-read.ts')).toEqual([]);
  });

  it('still rejects a symbolic-ref routing write', () => {
    const source = "await git(['symbolic-ref', 'refs/conductor/demo/repairing', 'refs/heads/repair']);";
    expect(protectedRoutingRefWrites(source, 'fixture-symbolic-ref-write.ts')).toHaveLength(1);
  });

  // Covers: S9.6
  it('rejects single-operand symbolic-ref deletions of routing refs, including quiet deletes', () => {
    const deletes = [
      "git(['symbolic-ref', '-d', 'refs/conductor/demo/repairing'])",
      "git(['symbolic-ref', '--delete', 'refs/conductor/demo/routes/r1'])",
      "git(['symbolic-ref', '-q', '-d', repairMarkerRefFor('demo')])",
    ];
    const source = [
      'async function remove() {',
      "  await git(['symbolic-ref', '-q', 'HEAD']);",
      ...deletes.map((call) => `  await ${call};`),
      '}',
    ].join('\n');
    expect(protectedRoutingRefWrites(source)).toEqual(deletes);
  });

  // Covers: S9.6
  it('rejects symbolic-ref assignments with helper-derived operands while allowing lookups', () => {
    const assignments = [
      "git(['symbolic-ref', repairMarkerRefFor('demo'), 'refs/heads/repair'])",
      "git(['symbolic-ref', 'HEAD', routeRecordRefFor('demo', 'r1')])",
    ];
    const source = [
      'async function assign() {',
      "  await git(['symbolic-ref', '--short', routeRecordRefFor('demo', 'r1')]);",
      ...assignments.map((call) => `  await ${call};`),
      '}',
    ].join('\n');
    expect(protectedRoutingRefWrites(source)).toEqual(assignments);
  });

  it('allows the bounded teardown deletion through routingTeardownRefNames', async () => {
    const teardown = await readFile(join(engineRoot, 'restack/restack-refs-cleanup.ts'), 'utf8');
    expect(teardown).toContain('routingTeardownRefNames(slug)');
    expect(teardown).toContain('delete ${ref} ${oid}');
    expect(protectedRoutingRefWrites(teardown, 'restack-refs-cleanup.ts')).toEqual([]);
  });

  // Covers: task:201
  it('keeps all route-record and repairing writes in the fenced route store', async () => {
    const files = await sourceFiles(engineRoot);
    const violations = (
      await Promise.all(
        files.map(async (file) => ({
          file,
          writes: protectedRoutingRefWrites(await readFile(file, 'utf8'), file),
        })),
      )
    ).flatMap(({ file, writes }) =>
      writes.length > 0 && file !== routeStore ? [relative(engineRoot, file).replaceAll('\\', '/')] : [],
    );

    expect(violations.sort()).toEqual([]);
    const storeWrites = protectedRoutingRefWrites(await readFile(routeStore, 'utf8'), routeStore);
    expect(storeWrites).toHaveLength(1);
    const store = await readFile(routeStore, 'utf8');
    expect(store).toContain("case 'update-branch'");
    expect(store).toContain('`update ${op.ref} ${op.new} ${op.old}`');
    expect(store).toContain("case 'create-pin'");
    expect(store).toContain('`update ${op.ref} ${op.new} ${ZERO_SHA}`');
    expect(store).toContain("case 'update-marker'");
    expect(store).toContain('`update ${repairMarkerRefFor(slug)} ${op.new} ${op.old}`');
  });
});
