// Shared real-Git fixture for review-admission integration tests.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { PersistedPrdAuditVerdict } from '../../src/engine/prd-audit-verdict-store.js';
import { readReviewAdmission, seedFirstUseReviewAdmission } from '../../src/engine/review-admission.js';

const execFileAsync = promisify(execFile);

export const git = (cwd: string, ...args: string[]) => execFileAsync('git', ['-C', cwd, ...args]);

export class AdmissionRepositories {
  private readonly roots: string[] = [];

  /** A feature checkout with durable state naming `slug`, optionally seeded as a proven new feature. */
  async create(options: { slug?: string; seed?: boolean; root?: string } = {}): Promise<string> {
    const slug = options.slug ?? 'demo';
    const root = options.root ?? (await mkdtemp(join(tmpdir(), 'review-admission-')));
    if (!options.root) {
      this.roots.push(root);
      await execFileAsync('git', ['init', '-b', 'main', root]);
      await git(root, 'config', 'user.email', 'review-admission@example.test');
      await git(root, 'config', 'user.name', 'Review Admission');
    }
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'conduct-state.json'), JSON.stringify({ feature_desc: slug }));
    if (options.seed !== false) {
      const seeded = await seedFirstUseReviewAdmission(root, {
        slug,
        scope: { kind: 'flat' },
        planIdentity: 'plan-identity',
        provenCreated: true,
      });
      if (seeded !== 'seeded') throw new Error(`fixture could not seed review admission: ${seeded}`);
    }
    return root;
  }

  track(root: string): void {
    this.roots.push(root);
  }

  async cleanup(): Promise<void> {
    await Promise.all(this.roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  }
}

export async function admissionGate(root: string, gate: 'prd_audit' | 'architecture_review_as_built', slug = 'demo') {
  const stored = await readReviewAdmission(root, slug);
  if (stored.kind !== 'record') throw new Error(`expected a review-admission record, got ${stored.kind}`);
  return { stored, gate: stored.record.entries.flat!.gates[gate]! };
}

/** A minimal persisted PRD-audit verdict carrying one FIXABLE finding. */
export function prdVerdict(
  attemptId: string,
  options: { disposition?: 'accept' | 'refuse'; criterion?: string } = {},
): PersistedPrdAuditVerdict {
  const criterionId = options.criterion ?? 'S1.1';
  return {
    attemptId,
    codeStamp: 'a'.repeat(40),
    complete: true,
    diagnostics: [],
    judgment: {
      criterionJudgments: [
        {
          criterionId,
          grade: 'FIXABLE',
          evidence: `evidence for ${attemptId}`,
          rationale: `rationale for ${attemptId}`,
          ownerTaskId: '1',
        },
      ],
      noOwnerObservations: [],
    },
    recordedDispositions: options.disposition
      ? [
          {
            criterionId,
            grade: 'FIXABLE',
            decision: options.disposition,
            authority: 'operator',
            rationale: 'operator decision',
          },
        ]
      : [],
  } as unknown as PersistedPrdAuditVerdict;
}
