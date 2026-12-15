import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineContentStamp } from '../../src/engine/engine-version-id.js';

/** Mirrors the production binding used when replay coverage is validated. */
export function runningEngineStamp(moduleUrl: string): string {
  const published = engineContentStamp(dirname(fileURLToPath(moduleUrl)));
  return /^[a-f0-9]{12}$/.test(published)
    ? published
    : createHash('sha256').update(published, 'utf8').digest('hex').slice(0, 12);
}
