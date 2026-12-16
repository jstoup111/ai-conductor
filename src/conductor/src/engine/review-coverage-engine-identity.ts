import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineContentStamp } from './engine-version-id.js';

/**
 * Replay authority needs an identity for the engine that actually executed a
 * review. Published builds already carry one. Source checkouts deliberately
 * keep engineContentStamp's `dev` cache contract, so derive a distinct digest
 * from the complete executing engine tree instead. A failed read is unknown,
 * never a digest of the sentinel.
 */
async function engineFiles(root: string, directory = root): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const children = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return engineFiles(root, path);
      return entry.isFile() && /\.(?:[cm]?js|ts)$/.test(entry.name) ? [path] : [];
    }),
  );
  return children.flat().sort((left, right) => relative(root, left).localeCompare(relative(root, right)));
}

export async function reviewCoverageEngineIdentity(moduleUrl: string): Promise<string | undefined> {
  const engineDir = dirname(fileURLToPath(moduleUrl));
  const published = engineContentStamp(engineDir);
  if (/^[a-f0-9]{12}$/.test(published)) return published;
  try {
    const hash = createHash('sha256');
    for (const path of await engineFiles(engineDir)) {
      hash.update(relative(engineDir, path));
      hash.update('\0');
      hash.update(await readFile(path));
      hash.update('\0');
    }
    return hash.digest('hex').slice(0, 12);
  } catch {
    return undefined;
  }
}
