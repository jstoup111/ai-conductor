import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';

import * as prettier from 'prettier';
import * as prettierPluginSh from 'prettier-plugin-sh';

const arguments_ = process.argv.slice(2);
const write = arguments_.includes('--write');
const check = arguments_.includes('--check');
const all = arguments_.includes('--all');
const build = arguments_.includes('--build');
const baseArgument = arguments_.indexOf('--base');
const base = baseArgument === -1 ? 'origin/main' : arguments_[baseArgument + 1];

class ParserRejection extends Error {}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function gitOutput(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

function lines(value) {
  return value === '' ? [] : value.split('\n').filter(Boolean);
}

function parserFor(path, source) {
  if ((path.startsWith('src/conductor/') || path.startsWith('plugins/')) && /\.(?:ts|mts)$/.test(path))
    return 'typescript';
  if (path.endsWith('.sh')) return 'sh';
  if (!path.includes('.') || path.lastIndexOf('/') > path.lastIndexOf('.')) {
    const firstLine = source.split(/\r?\n/, 1)[0];
    if (/^#!.*\b(?:ba)?sh\b/.test(firstLine)) return 'sh';
  }
  return undefined;
}

function resolveBase(root, reference) {
  try {
    return git(root, ['merge-base', reference, 'HEAD']);
  } catch {
    console.error(`format: cannot resolve base reference "${reference}"`);
    process.exit(1);
  }
}

function resolveBuildBase(root) {
  const buildBase = process.env.AI_CONDUCTOR_BUILD_BASE;
  if (!buildBase || !/^[0-9a-f]{40}$/i.test(buildBase)) {
    console.error('format: --build requires AI_CONDUCTOR_BUILD_BASE to be a full commit SHA');
    return undefined;
  }

  try {
    const resolved = git(root, ['rev-parse', '--verify', `${buildBase}^{commit}`]);
    if (resolved !== buildBase.toLowerCase()) throw new Error('commit identity mismatch');
    execFileSync('git', ['merge-base', '--is-ancestor', resolved, 'HEAD'], { cwd: root });
    return resolved;
  } catch {
    console.error(`format: cannot verify build base "${buildBase}"`);
    return undefined;
  }
}

async function candidates(root) {
  if (build) {
    const buildBase = resolveBuildBase(root);
    if (!buildBase) return undefined;
    return [
      ...new Set(
        gitOutput(root, ['diff', '--name-only', '-z', '--diff-filter=ACMR', buildBase, 'HEAD'])
          .split('\0')
          .filter(Boolean),
      ),
    ];
  }

  if (all) return lines(git(root, ['ls-files']));

  const mergeBase = resolveBase(root, base);
  return [
    ...new Set([
      ...lines(git(root, ['diff', '--name-only', '--diff-filter=ACMR', mergeBase, 'HEAD'])),
      ...lines(git(root, ['diff', '--name-only', '--diff-filter=ACMR', mergeBase])),
      ...lines(git(root, ['ls-files', '--others', '--exclude-standard'])),
    ]),
  ];
}

/**
 * Resolve one eligible file through the single formatter pipeline used by
 * BUILD write/check and ordinary manual modes.  Selection stays outside this
 * helper; callers retain their distinct failure and write policies.
 */
async function formatFile(root, path, ignorePath, config) {
  const file = resolve(root, path);
  if (!lstatSync(file).isFile()) return undefined;

  const source = readFileSync(file, 'utf8');
  const parser = parserFor(path, source);
  if (!parser || (await prettier.getFileInfo(file, { ignorePath })).ignored) return undefined;

  const options = {
    ...(await prettier.resolveConfig(file, { config })),
    parser,
    plugins: [prettierPluginSh],
  };
  try {
    return { file, source, formatted: await prettier.format(source, options) };
  } catch (error) {
    if (error instanceof SyntaxError) throw new ParserRejection(error.message);
    throw error;
  }
}

async function main() {
  if (write === check || (baseArgument !== -1 && !base) || (build && (all || baseArgument !== -1))) {
    console.error('format: specify exactly one of --check or --write');
    process.exitCode = 1;
    return;
  }

  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  const ignorePath = resolve(root, '.prettierignore');
  const config = resolve(root, '.prettierrc.json');
  let failed = false;

  const selected = await candidates(root);
  if (!selected) {
    process.exitCode = 1;
    return;
  }

  if (write && build) {
    const pendingWrites = [];

    for (const path of selected.sort()) {
      try {
        const result = await formatFile(root, path, ignorePath, config);
        if (result && result.formatted !== result.source) pendingWrites.push([result.file, result.formatted]);
      } catch (error) {
        if (error instanceof ParserRejection) return;
        const message = error instanceof Error ? error.message.split('\n', 1)[0] : String(error);
        console.error(`format: file access failure: ${path}: ${message}`);
        process.exitCode = 1;
        return;
      }
    }

    for (const [file, formatted] of pendingWrites) writeFileSync(file, formatted);
    return;
  }

  for (const path of selected.sort()) {
    try {
      const result = await formatFile(root, path, ignorePath, config);
      if (!result) continue;
      if (check) {
        if (result.formatted !== result.source) {
          console.log(`not canonical: ${relative(root, result.file)}`);
          failed = true;
        }
      } else {
        if (result.formatted !== result.source) writeFileSync(result.file, result.formatted);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n', 1)[0] : String(error);
      const label = error instanceof ParserRejection ? 'syntax error' : 'file access failure';
      console.log(`${label}: ${path}: ${message}`);
      failed = true;
    }
  }

  if (failed) process.exitCode = 1;
}

await main();
