import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const generatedPaths = ['CHANGELOG.md', 'VERSION'];

// One adapter per maintenance run. The checkout starts at the commit used to
// collect candidates and render the release, including on manual retries.
export function createReleaseBranch({ base, branch, cwd }) {
  const ref = `refs/heads/${branch}`;
  const git = async (...args) => (await run('git', args, { cwd, encoding: 'utf8' })).stdout;
  const remoteHead = async (name) => (await git('ls-remote', 'origin', name)).split(/\s+/)[0];
  const readMainHead = () => remoteHead(`refs/heads/${base}`);
  let inspectedHead;

  return {
    readMainHead,
    async readBranchHead() {
      const head = await remoteHead(ref);
      if (!head || head !== inspectedHead) throw new Error('Release branch moved before readiness publication');
      return head;
    },
    async readBranchFiles() {
      const renderBase = (await git('rev-parse', 'HEAD')).trim();
      if ((await readMainHead()) !== renderBase) throw new Error('Stale release render: main advanced');
      inspectedHead = await remoteHead(ref);
      if (!inspectedHead) return undefined;

      await git('fetch', 'origin', ref);
      if ((await git('rev-parse', 'FETCH_HEAD')).trim() !== inspectedHead) {
        throw new Error('Release branch moved during inspection');
      }
      const paths = await git('diff', '--name-only', '--no-renames', '-z', `${renderBase}...${inspectedHead}`);
      const foreign = paths.split('\0').filter((path) => path && !generatedPaths.includes(path));
      if (foreign.length) throw new Error(`Release branch contains foreign edits: ${foreign.join(', ')}`);

      // Even an identical changelog must be regenerated if its parent is stale.
      // Otherwise the PR's comparison base stays pinned to the first release render.
      if ((await git('show', '-s', '--format=%P', inspectedHead)).trim() !== renderBase) return undefined;
      /** @type {Record<string, string>} */
      const files = {};
      for (const path of generatedPaths) files[path] = await git('show', `${inspectedHead}:${path}`);
      return files;
    },
    async pushGeneratedBranch({ expectedBaseHead = '', files, message }) {
      if (inspectedHead === undefined) throw new Error('Release branch was not inspected');
      if (!expectedBaseHead || (await readMainHead()) !== expectedBaseHead) {
        throw new Error('Stale release render: main advanced before push');
      }
      await git('checkout', '-B', branch, expectedBaseHead);
      for (const path of generatedPaths) await writeFile(join(cwd, path), files[path]);
      await git('add', '--', ...generatedPaths);
      await git(
        '-c',
        'user.name=release-pr-maintainer',
        '-c',
        'user.email=release-pr-maintainer@users.noreply.github.com',
        'commit',
        '-m',
        message,
      );
      await git('push', `--force-with-lease=${ref}:${inspectedHead}`, 'origin', `HEAD:${ref}`);
      inspectedHead = (await git('rev-parse', 'HEAD')).trim();
    },
  };
}
