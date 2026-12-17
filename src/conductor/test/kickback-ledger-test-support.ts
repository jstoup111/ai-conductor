import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  issueVerifiedRepairGrant,
  updateKickbackLedger,
  type KickbackLedger,
} from '../src/engine/kickback-ledger.js';
import type { VerifiedRepairGrant } from '../src/engine/verified-repair.js';

/** Seed durable ledger state for tests without exporting a production writer. */
export async function writeKickbackLedger(projectRoot: string, ledger: KickbackLedger): Promise<void> {
  const path = join(projectRoot, '.pipeline', 'kickback-ledger.json');
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.test-seed.tmp`;
  await writeFile(temporary, JSON.stringify(ledger, null, 2));
  await rename(temporary, path);
}

/** Exercise the in-memory grant issuer through the normal ledger lease. */
export async function settleVerifiedRepairGrantForTest(
  projectRoot: string,
  grant: VerifiedRepairGrant,
): Promise<'granted' | 'already-granted' | 'refused'> {
  return updateKickbackLedger(projectRoot, (ledger) => {
    const issued = issueVerifiedRepairGrant(ledger, grant);
    return { ledger: issued.ledger, result: issued.kind };
  });
}
