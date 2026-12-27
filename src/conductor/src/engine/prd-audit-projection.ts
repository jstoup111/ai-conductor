import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';

import { AcceptedWideningDecisionStore, type AcceptedWideningDecision } from './accepted-widenings.js';
import {
  prdWideningCasesForState,
  readRemediationCaseStoreFeature,
  RemediationCaseStore,
  type RemediationCasePrdWideningRecord,
  type RemediationCaseStoreFailureReason,
} from './remediation-case-store.js';
import { parseCoherenceArtifact, type CoherenceRow } from './coherence-parse.js';
import { parseCoherenceWaiverDeclaration } from './engineer/coherence-waiver.js';
import { resolveFeatureStoriesRef } from './plan-stories-reference.js';
import { resolveFeatureArtifact, worktreeManifestSource } from './feature-manifest-source.js';
import { readSealedStoryCriteria, splitStoryBlocks } from './story-criteria.js';
import { isTestPath } from './test-path.js';
import type { PrdAuditRequirementAssociation } from './prd-audit-contract.js';
import { PRD_AUDIT_HISTORY_PATH, prdAuditHistoryDigest, readPrdAuditHistory } from './prd-audit-history.js';

/** Incremented only when the engine-rendered PRD-audit input contract changes. */
export const PRD_AUDIT_PROJECTION_VERSION = 7;
export const PRD_AUDIT_ASSIGNMENT_VERSION = 1;

const PRD_AUDIT_DIFF_EXCERPT_PER_FILE_BYTES = 256 * 1024;
const PRD_AUDIT_DIFF_EXCERPT_TOTAL_BYTES = 512 * 1024;

/**
 * BUILD-time snapshot of the largest observed normal source inputs.
 * The live-corpus tier enforces that shipped limits continue to admit the corpus.
 */
export const PRD_AUDIT_PROJECTION_CORPUS_MAXIMA_BYTES = {
  planIntentBytes: 1_708, // .docs/plans/rejected-build-review-reviewer-output-is-not-retai.md (1,708 B)
  planTasksBytes: 248_796, // .docs/plans/a-change-to-one-stacked-child-cannot-be-carried-in.md (248,796 B)
  criteriaBytes: 43_226, // .docs/stories/projects-cannot-add-portable-non-competing-build-r.md (43,226 B)
  prdIntentBytes: 17_991, // .docs/specs/2026-08-13-build-review-rubric-dispositions-and-fan-out.md (17,991 B)
  coherenceBytes: 68_397, // .docs/coherence/a-change-to-one-stacked-child-cannot-be-carried-in.md (68,397 B)
  historyBytes: 0,
} as const;

/** A non-empty history allowance when the repository corpus has no current history artifact. */
export const PRD_AUDIT_PROJECTION_MIN_HISTORY_BYTES = 256 * 1024;

/** Allows the versioned projection wrapper and JSON structure around its bounded sections. */
export const PRD_AUDIT_PROJECTION_ENVELOPE_OVERHEAD_BYTES = 64 * 1024;

function roundUpPowerOfTwo(bytes: number): number {
  let rounded = 1;
  while (rounded < bytes) rounded *= 2;
  return rounded;
}

const PRD_AUDIT_PROJECTION_COMPONENT_LIMITS = {
  planIntentBytes: roundUpPowerOfTwo(Math.max(256 * 1024, PRD_AUDIT_PROJECTION_CORPUS_MAXIMA_BYTES.planIntentBytes)),
  planTasksBytes: roundUpPowerOfTwo(Math.max(256 * 1024, PRD_AUDIT_PROJECTION_CORPUS_MAXIMA_BYTES.planTasksBytes)),
  criteriaBytes: roundUpPowerOfTwo(Math.max(256 * 1024, PRD_AUDIT_PROJECTION_CORPUS_MAXIMA_BYTES.criteriaBytes)),
  prdIntentBytes: roundUpPowerOfTwo(PRD_AUDIT_PROJECTION_CORPUS_MAXIMA_BYTES.prdIntentBytes),
  coherenceBytes: roundUpPowerOfTwo(PRD_AUDIT_PROJECTION_CORPUS_MAXIMA_BYTES.coherenceBytes),
  historyBytes: roundUpPowerOfTwo(
    Math.max(PRD_AUDIT_PROJECTION_MIN_HISTORY_BYTES, PRD_AUDIT_PROJECTION_CORPUS_MAXIMA_BYTES.historyBytes),
  ),
} as const;

const PRD_AUDIT_PROJECTION_TOTAL_LIMIT_BYTES = roundUpPowerOfTwo(
  PRD_AUDIT_PROJECTION_COMPONENT_LIMITS.planIntentBytes +
    PRD_AUDIT_PROJECTION_COMPONENT_LIMITS.planTasksBytes +
    PRD_AUDIT_PROJECTION_COMPONENT_LIMITS.criteriaBytes +
    PRD_AUDIT_PROJECTION_COMPONENT_LIMITS.prdIntentBytes +
    PRD_AUDIT_PROJECTION_COMPONENT_LIMITS.coherenceBytes +
    PRD_AUDIT_PROJECTION_COMPONENT_LIMITS.historyBytes +
    PRD_AUDIT_DIFF_EXCERPT_TOTAL_BYTES +
    PRD_AUDIT_PROJECTION_ENVELOPE_OVERHEAD_BYTES,
);

export const PRD_AUDIT_PROJECTION_LIMITS = {
  ...PRD_AUDIT_PROJECTION_COMPONENT_LIMITS,
  totalBytes: PRD_AUDIT_PROJECTION_TOTAL_LIMIT_BYTES,
} as const;

export interface PrdAuditProjectionLimits {
  readonly planIntentBytes: number;
  readonly planTasksBytes: number;
  readonly criteriaBytes: number;
  readonly prdIntentBytes: number;
  readonly coherenceBytes: number;
  readonly historyBytes: number;
  readonly totalBytes: number;
}

/**
 * The projection core stays below lifecycle completion and rebase orchestration.
 * Its runtime adapter owns these engine-facing inputs, preventing a projection
 * from becoming a dependency of the verdict readers that consume it.
 */
export interface PrdAuditProjectionDependencies {
  readonly resolveFeaturePlanPath: (
    projectRoot: string,
    featureDesc: string | undefined,
  ) => Promise<string | undefined>;
  readonly buildArtifactResolutionContext: (
    projectRoot: string,
    options: { readonly planPath: string; readonly featureDesc: string | undefined },
  ) => Promise<PrdAuditArtifactResolutionContext>;
  readonly resolveFeaturePrdPaths: (
    projectRoot: string,
    context: PrdAuditArtifactResolutionContext,
  ) => Promise<string[]>;
  readonly parsePlanTaskBodies: (plan: string) => Map<string, string>;
  readonly parsePlanTaskDoneWhen: (plan: string) => PrdAuditParsedDoneWhen;
  readonly parsePlanTaskStoryIds: (task: string) => string[];
  readonly collectUnverifiedDoneWhenChecks: (status: unknown) => PrdAuditProjection['unverifiedDoneWhen'];
  readonly makeGitRunner: (projectRoot: string) => PrdAuditProjectionGitRunner;
  readonly originDefaultBranch: (git: PrdAuditProjectionGitRunner) => Promise<string | null>;
  readonly resolveBase: (git: PrdAuditProjectionGitRunner, localBase: string) => Promise<{ readonly ref: string }>;
}

export interface PrdAuditArtifactResolutionContext {
  readonly planPath?: string;
  readonly activePlanPath?: string;
  readonly featureDesc?: string;
  readonly featureIdentities: readonly string[];
  readonly changedPaths: ReadonlySet<string>;
}

export interface PrdAuditParsedDoneWhen extends Map<string, string[]> {
  readonly malformedTaskIds: ReadonlySet<string>;
}

export interface PrdAuditProjectionGitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type PrdAuditProjectionGitRunner = (args: string[]) => Promise<PrdAuditProjectionGitResult>;

export interface PrdAuditProjection {
  readonly version: typeof PRD_AUDIT_PROJECTION_VERSION;
  readonly plan: { readonly intent: string };
  readonly criteria: readonly {
    readonly id: string;
    readonly storyId: string;
    readonly kind: 'happy' | 'negative';
    readonly text: string;
    /** Source-qualified requirements explicitly mapped by this story, never reviewer prose. */
    readonly requirementAssociations: readonly PrdAuditRequirementAssociation[];
  }[];
  /**
   * The engine-owned audit unit inventory.  A reviewer is given the complete
   * projection for context, but this section is the only authority for a
   * narrowed request: it ties each sealed criterion to the requirement and
   * plan-task evidence that can make the criterion change.
   */
  readonly assignment: PrdAuditAssignment;
  readonly tasks: readonly {
    readonly id: string;
    readonly storyIds: readonly string[];
    readonly doneWhen: readonly string[];
  }[];
  /** Explicit task-close exceptions for the auditor to judge in context. */
  readonly unverifiedDoneWhen: readonly {
    readonly taskId: string;
    readonly check: string;
    readonly reason: string;
  }[];
  readonly prd:
    | { readonly kind: 'absent' }
    | {
        /** Every feature-matching PRD stays available to the reviewer. */
        readonly sources: readonly {
          readonly path: string;
          readonly requirements: readonly { readonly id: string; readonly text: string }[];
          /** PRD intent is source-qualified so scope judgments cannot invent it. */
          readonly intent: PrdIntentEvidence;
        }[];
        /** Compatibility view of the first deterministic source. */
        readonly path: string;
        readonly requirements: readonly { readonly id: string; readonly text: string }[];
        /** Feature-scoped coherence-waived requirements that need no audit coverage. */
        readonly waivedRequirements: readonly (PrdAuditRequirementAssociation & { readonly rationale: string })[];
      };
  readonly coherence: readonly CoherenceRow[] | { readonly kind: 'absent' };
  readonly changes: {
    readonly base: string;
    readonly head: string;
    readonly changedFiles: readonly { readonly path: string; readonly additions: number; readonly deletions: number }[];
    readonly excerpts: readonly string[];
    readonly omittedFiles: readonly {
      readonly path: string;
      readonly digest: string;
      readonly locator: {
        readonly kind: 'git-diff';
        readonly range: string;
        readonly path: string;
      };
    }[];
  };
  readonly history:
    | { readonly kind: 'absent' }
    | {
        readonly decisions: readonly AcceptedWideningDecision[];
        readonly cases: readonly RemediationCasePrdWideningRecord[];
        readonly laps: readonly {
          readonly attemptId: string;
          readonly ordinal: number;
          readonly codeStamp: string | null;
          readonly complete: boolean;
          readonly passCount: number;
          readonly findings: readonly {
            readonly id: string;
            readonly kind: 'criterion' | 'no-owner';
            readonly key: string;
            readonly grade: string;
            readonly rationale: string;
            readonly disposition: unknown;
          }[];
          readonly repairs: readonly {
            readonly receiptId: string;
            readonly criteria: readonly string[];
            readonly taskIds: readonly { readonly id: string; readonly status: string }[];
          }[];
        }[];
        readonly lapHistory?: { readonly path: typeof PRD_AUDIT_HISTORY_PATH; readonly digest: string };
      };
}

export type PrdAuditDependencyReference =
  | { readonly kind: 'criterion'; readonly id: string; readonly digest: string }
  | { readonly kind: 'requirement'; readonly path: string; readonly requirementId: string; readonly digest?: string }
  | { readonly kind: 'task-evidence'; readonly taskId: string; readonly digest: string }
  | { readonly kind: 'implementation'; readonly path: string; readonly digest: string };

export interface PrdAuditAssignmentUnit {
  readonly criterionId: string;
  readonly sealedTextDigest: string;
  readonly requirementAssociations: readonly PrdAuditRequirementAssociation[];
  readonly taskEvidence: readonly { readonly taskId: string; readonly digest: string }[];
  readonly dependencies: readonly PrdAuditDependencyReference[];
}

export interface PrdAuditAssignment {
  readonly version: typeof PRD_AUDIT_ASSIGNMENT_VERSION;
  readonly units: readonly PrdAuditAssignmentUnit[];
  /** Changed implementation evidence that no criterion can own. */
  readonly unassignableImplementation?: readonly { readonly path: string; readonly digest: string }[];
}

export type PrdAuditAssignmentScope =
  | {
      readonly kind: 'scoped';
      readonly assignedCriterionIds: readonly string[];
      readonly retainedCriterionIds: readonly string[];
    }
  | { readonly kind: 'full'; readonly reason: 'unmappable-dependency' | 'invalid-assignment' };

export type PrdIntentSection = { readonly kind: 'present'; readonly text: string } | { readonly kind: 'absent' };

export interface PrdIntentEvidence {
  readonly goals: PrdIntentSection;
  readonly nonGoals: PrdIntentSection;
  readonly inScope: PrdIntentSection;
  readonly outOfScope: PrdIntentSection;
}

export type PrdAuditProjectionResult =
  | { readonly ok: true; readonly projection: PrdAuditProjection }
  | {
      readonly ok: false;
      readonly fault: {
        readonly dimension: string;
        readonly source?: string;
        readonly detail?: string;
        readonly actual?: number;
        readonly limit?: number;
      };
    };

function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf-8');
}
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function projectionLimitFault(
  projection: PrdAuditProjection,
  limits: PrdAuditProjectionLimits,
): Extract<PrdAuditProjectionResult, { ok: false }> | undefined {
  const sections: readonly { readonly dimension: string; readonly actual: number; readonly limit: number }[] = [
    { dimension: 'plan-intent', actual: serializedBytes(projection.plan), limit: limits.planIntentBytes },
    { dimension: 'plan-tasks', actual: serializedBytes(projection.tasks), limit: limits.planTasksBytes },
    { dimension: 'criteria', actual: serializedBytes(projection.criteria), limit: limits.criteriaBytes },
    { dimension: 'prd-intent', actual: serializedBytes(projection.prd), limit: limits.prdIntentBytes },
    { dimension: 'coherence', actual: serializedBytes(projection.coherence), limit: limits.coherenceBytes },
    { dimension: 'history', actual: serializedBytes(projection.history), limit: limits.historyBytes },
    { dimension: 'total', actual: serializedBytes(projection), limit: limits.totalBytes },
  ];
  const overflow = sections.find(({ actual, limit }) => actual > limit);
  return overflow === undefined ? undefined : { ok: false, fault: overflow };
}

function repoPath(projectRoot: string, path: string): string {
  return relative(projectRoot, path).replaceAll('\\', '/');
}

/** The plan's stated approach, or its title when the plan carries no approach section (#3765). */
function planIntent(plan: string): string | undefined {
  const match = /^##\s+Technical Approach\s*$/im.exec(plan);
  const section = match ? (plan.slice(match.index + match[0].length).split(/^##\s+/m, 1)[0] ?? '') : '';
  const approach = section
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean);
  return approach ?? (/^#\s+(\S.*)$/m.exec(plan)?.[1]?.trim() || undefined);
}

interface PrdAuditStoryRequirementReference {
  readonly path?: string;
  readonly requirementId: string;
}

type PrdAuditCriterionWithoutRequirements = Omit<PrdAuditProjection['criteria'][number], 'requirementAssociations'>;
type PrdAuditRequirementSource = {
  readonly path: string;
  readonly requirements: readonly { readonly id: string; readonly text: string }[];
};

function criteriaFromStories(stories: string): {
  readonly criteria: readonly PrdAuditCriterionWithoutRequirements[];
  readonly requirementReferencesByStory: ReadonlyMap<string, readonly PrdAuditStoryRequirementReference[]>;
  readonly malformed: readonly string[];
} {
  const sealedCriteria = readSealedStoryCriteria(stories);
  if (!sealedCriteria.ok)
    return {
      criteria: [],
      requirementReferencesByStory: new Map(),
      malformed: sealedCriteria.diagnostics.map((diagnostic) => diagnostic.detail),
    };

  const requirementReferencesByStory = new Map(
    splitStoryBlocks(stories)
      .filter((block): block is typeof block & { readonly id: string } => block.id !== undefined)
      .map((block) => [
        block.id,
        [...block.text.matchAll(/^\s*\*\*Requirements?\s*:\*\*\s*(.+?)\s*$/gim)].flatMap((match) =>
          [...match[1].matchAll(/(?:(\.?[\w./-]+\.md)\s*:\s*)?\b(FR-\d+[A-Za-z]?)\b/gi)].map((reference) => ({
            path: reference[1],
            requirementId: reference[2]!.toUpperCase(),
          })),
        ),
      ]),
  );
  return {
    criteria: sealedCriteria.criteria,
    requirementReferencesByStory,
    malformed: [],
  };
}

function resolveRequirementAssociations(
  criteria: readonly PrdAuditCriterionWithoutRequirements[],
  referencesByStory: ReadonlyMap<string, readonly PrdAuditStoryRequirementReference[]>,
  sources: readonly PrdAuditRequirementSource[],
): PrdAuditProjection['criteria'] {
  const requirementsById = new Map<string, PrdAuditRequirementAssociation[]>();
  const requirementKeys = new Set<string>();
  for (const source of sources) {
    for (const requirement of source.requirements) {
      const association = { path: source.path, requirementId: requirement.id.toUpperCase() };
      requirementKeys.add(`${association.path}\u0000${association.requirementId}`);
      const matches = requirementsById.get(association.requirementId) ?? [];
      matches.push(association);
      requirementsById.set(association.requirementId, matches);
    }
  }
  return criteria.map((criterion) => {
    const associations = (referencesByStory.get(criterion.storyId) ?? []).flatMap((reference) => {
      if (reference.path !== undefined) {
        const association = { path: reference.path, requirementId: reference.requirementId };
        return requirementKeys.has(`${association.path}\u0000${association.requirementId}`) ? [association] : [];
      }
      const matches = requirementsById.get(reference.requirementId) ?? [];
      return matches.length === 1 ? matches : [];
    });
    return {
      ...criterion,
      requirementAssociations: associations.filter(
        (association, index) =>
          associations.findIndex(
            (candidate) => candidate.path === association.path && candidate.requirementId === association.requirementId,
          ) === index,
      ),
    };
  });
}

function digest(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

/**
 * Produce a complete, source-qualified dependency inventory.  This is kept
 * independent from a provider response: prose returned by a reviewer can
 * never add a dependency or narrow the next audit request.
 */
export function buildPrdAuditAssignment(
  criteria: PrdAuditProjection['criteria'],
  tasks: PrdAuditProjection['tasks'],
  requirementSources: readonly PrdAuditRequirementSource[] = [],
  implementationByTask: ReadonlyMap<string, readonly { readonly path: string; readonly digest: string }[]> = new Map(),
): PrdAuditAssignment {
  const tasksByStory = new Map<string, readonly { readonly id: string; readonly doneWhen: readonly string[] }[]>();
  for (const task of tasks) {
    for (const storyId of task.storyIds) {
      const owned = tasksByStory.get(storyId) ?? [];
      tasksByStory.set(storyId, [...owned, task]);
    }
  }

  return {
    version: PRD_AUDIT_ASSIGNMENT_VERSION,
    units: criteria.map((criterion) => {
      const taskEvidence = (tasksByStory.get(criterion.storyId) ?? [])
        .map((task) => ({ taskId: task.id, digest: digest(JSON.stringify(task.doneWhen)) }))
        .sort((left, right) => left.taskId.localeCompare(right.taskId));
      const implementation = (tasksByStory.get(criterion.storyId) ?? [])
        .flatMap((task) => implementationByTask.get(task.id) ?? [])
        .filter((entry, index, all) => all.findIndex((candidate) => candidate.path === entry.path) === index)
        .sort((left, right) => left.path.localeCompare(right.path));
      const requirementAssociations = [...criterion.requirementAssociations].sort((left, right) =>
        `${left.path}\u0000${left.requirementId}`.localeCompare(`${right.path}\u0000${right.requirementId}`),
      );
      return {
        criterionId: criterion.id,
        sealedTextDigest: digest(criterion.text),
        requirementAssociations,
        taskEvidence,
        dependencies: [
          { kind: 'criterion' as const, id: criterion.id, digest: digest(criterion.text) },
          ...requirementAssociations.map((association) => {
            const requirement = requirementSources
              .find((source) => source.path === association.path)
              ?.requirements.find((candidate) => candidate.id.toUpperCase() === association.requirementId);
            return {
              kind: 'requirement' as const,
              ...association,
              ...(requirement === undefined ? {} : { digest: digest(requirement.text) }),
            };
          }),
          ...taskEvidence.map((evidence) => ({ kind: 'task-evidence' as const, ...evidence })),
          ...implementation.map((source) => ({ kind: 'implementation' as const, ...source })),
        ],
      };
    }),
  };
}

function validAssignmentReference(reference: unknown): reference is PrdAuditDependencyReference {
  if (!reference || typeof reference !== 'object') return false;
  const candidate = reference as Partial<PrdAuditDependencyReference>;
  if (candidate.kind === 'criterion')
    return (
      typeof candidate.id === 'string' &&
      candidate.id.length > 0 &&
      typeof candidate.digest === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(candidate.digest)
    );
  if (candidate.kind === 'requirement')
    return (
      typeof candidate.path === 'string' &&
      candidate.path.length > 0 &&
      typeof candidate.requirementId === 'string' &&
      candidate.requirementId.length > 0 &&
      (candidate.digest === undefined ||
        (typeof candidate.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(candidate.digest)))
    );
  if (candidate.kind === 'implementation') {
    return (
      typeof candidate.path === 'string' &&
      candidate.path.length > 0 &&
      typeof candidate.digest === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(candidate.digest)
    );
  }
  return (
    candidate.kind === 'task-evidence' &&
    typeof candidate.taskId === 'string' &&
    candidate.taskId.length > 0 &&
    typeof candidate.digest === 'string' &&
    /^sha256:[a-f0-9]{64}$/.test(candidate.digest)
  );
}

/**
 * Derive the mandatory subset from engine-owned dependencies. Unknown or
 * malformed input deliberately widens to a full audit, retaining no inferred
 * coverage. Callers may pass only references resolved from their current
 * projection or replay inventory.
 */
export function selectPrdAuditAssignment(
  assignment: unknown,
  changedDependencies: readonly PrdAuditDependencyReference[],
): PrdAuditAssignmentScope {
  if (!assignment || typeof assignment !== 'object') return { kind: 'full', reason: 'invalid-assignment' };
  const candidate = assignment as Partial<PrdAuditAssignment>;
  if (
    candidate.version !== PRD_AUDIT_ASSIGNMENT_VERSION ||
    !Array.isArray(candidate.units) ||
    candidate.units.length === 0
  ) {
    return { kind: 'full', reason: 'invalid-assignment' };
  }
  if (!changedDependencies.every(validAssignmentReference)) return { kind: 'full', reason: 'unmappable-dependency' };
  const identity = (reference: PrdAuditDependencyReference): string =>
    reference.kind === 'criterion'
      ? `criterion\u0000${reference.id}\u0000${reference.digest}`
      : reference.kind === 'requirement'
        ? `requirement\u0000${reference.path}\u0000${reference.requirementId}\u0000${reference.digest ?? ''}`
        : reference.kind === 'task-evidence'
          ? `task-evidence\u0000${reference.taskId}\u0000${reference.digest}`
          : `implementation\u0000${reference.path}\u0000${reference.digest}`;
  const changed = new Set(changedDependencies.map(identity));
  const units = candidate.units as readonly PrdAuditAssignmentUnit[];
  const ids = new Set<string>();
  for (const unit of units) {
    if (
      !unit ||
      typeof unit !== 'object' ||
      typeof unit.criterionId !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(unit.sealedTextDigest ?? '') ||
      !Array.isArray(unit.dependencies) ||
      !unit.dependencies.every(validAssignmentReference) ||
      ids.has(unit.criterionId)
    ) {
      return { kind: 'full', reason: 'invalid-assignment' };
    }
    ids.add(unit.criterionId);
  }
  const availableDependencies = new Set(units.flatMap((unit) => unit.dependencies.map(identity)));
  if ([...changed].some((dependency) => !availableDependencies.has(dependency))) {
    return { kind: 'full', reason: 'unmappable-dependency' };
  }
  const assigned = units
    .filter((unit) => unit.dependencies.some((reference) => changed.has(identity(reference))))
    .map((unit) => unit.criterionId);
  return {
    kind: 'scoped',
    assignedCriterionIds: assigned,
    retainedCriterionIds: units.filter((unit) => !assigned.includes(unit.criterionId)).map((unit) => unit.criterionId),
  };
}

function prdRequirements(prd: string): { readonly id: string; readonly text: string }[] {
  const heading = /^##\s+Functional Requirements\s*$/im.exec(prd);
  if (!heading || heading.index === undefined) return [];
  const section = prd.slice(heading.index + heading[0].length).split(/^##\s+/m, 1)[0] ?? '';
  const requirements: { id: string; text: string }[] = [];
  for (const line of section.split('\n')) {
    const match = line.match(/\b(FR-\d+[A-Za-z]?)(?:\*\*)?\s*:\s*(.+)$/i);
    if (!match) continue;
    const id = match[1].toUpperCase();
    const text = match[2].replace(/^\*\*|\*\*$/g, '').trim();
    if (text && !requirements.some((requirement) => requirement.id === id)) requirements.push({ id, text });
  }
  return requirements;
}

function prdIntentSection(prd: string, heading: string): PrdIntentSection {
  const match = new RegExp(`^##\\s+${heading}\\s*$`, 'im').exec(prd);
  if (!match || match.index === undefined) return { kind: 'absent' };
  const text = (prd.slice(match.index + match[0].length).split(/^##\s+/m, 1)[0] ?? '').trim();
  return { kind: 'present', text };
}

function prdIntent(prd: string): PrdIntentEvidence {
  return {
    goals: prdIntentSection(prd, 'Goals'),
    nonGoals: prdIntentSection(prd, 'Non-Goals'),
    inScope: prdIntentSection(prd, 'In Scope'),
    outOfScope: prdIntentSection(prd, 'Out of Scope'),
  };
}

function parseNumstat(text: string): PrdAuditProjection['changes']['changedFiles'] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, deleted, path] = line.split('\t');
      return { path, additions: Number.parseInt(added, 10) || 0, deletions: Number.parseInt(deleted, 10) || 0 };
    })
    .sort((left, right) => left.path.localeCompare(right.path));
}

function decodeGitQuotedPath(encoded: string): string {
  const bytes: number[] = [];
  for (let index = 0; index < encoded.length; index += 1) {
    const character = encoded[index]!;
    if (character !== '\\') {
      bytes.push(...Buffer.from(character));
      continue;
    }
    const escaped = encoded[index + 1];
    if (escaped !== undefined && /[0-7]/.test(escaped) && /^[0-7]{3}$/.test(encoded.slice(index + 1, index + 4))) {
      bytes.push(Number.parseInt(encoded.slice(index + 1, index + 4), 8));
      index += 3;
      continue;
    }
    const escapedBytes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11 };
    bytes.push(escaped === undefined ? 92 : (escapedBytes[escaped] ?? escaped.charCodeAt(0)));
    index += 1;
  }
  return Buffer.from(bytes).toString('utf-8');
}

function diffPathFromHeader(content: string): string | undefined {
  const header = content.match(/^diff --git (.+)$/m)?.[1];
  if (header === undefined) return undefined;
  const quoted = header.match(/^"a\/((?:\\.|[^"\\])*)" "b\/((?:\\.|[^"\\])*)"$/);
  if (quoted) return decodeGitQuotedPath(quoted[2]!);
  return header.match(/^a\/.* b\/(.+)$/)?.[1];
}

function boundedDiffExcerpts(
  diffText: string,
  range: string,
): Pick<PrdAuditProjection['changes'], 'excerpts' | 'omittedFiles'> | undefined {
  const excerpts: string[] = [];
  const omittedFiles: PrdAuditProjection['changes']['omittedFiles'][number][] = [];
  const files: { path: string; content: string }[] = [];
  for (const content of diffText.split(/(?=^diff --git )/m).filter(Boolean)) {
    const path = diffPathFromHeader(content);
    if (path === undefined) return undefined;
    files.push({ path, content });
  }

  let includedBytes = 0;
  for (const { path, content } of files.sort((left, right) => left.path.localeCompare(right.path))) {
    const bytes = Buffer.byteLength(content, 'utf-8');
    if (bytes > PRD_AUDIT_DIFF_EXCERPT_PER_FILE_BYTES || includedBytes + bytes > PRD_AUDIT_DIFF_EXCERPT_TOTAL_BYTES) {
      omittedFiles.push({
        path,
        digest: `sha256:${createHash('sha256').update(content).digest('hex')}`,
        locator: { kind: 'git-diff', range, path },
      });
      continue;
    }
    includedBytes += bytes;
    excerpts.push(content);
  }
  return { excerpts, omittedFiles };
}

async function discoverLocalBase(
  git: PrdAuditProjectionGitRunner,
  originDefaultBranch: PrdAuditProjectionDependencies['originDefaultBranch'],
): Promise<string> {
  const fromOrigin = await originDefaultBranch(git);
  if (fromOrigin) return fromOrigin;
  const current = (await git(['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
  const branches = (await git(['branch', '--format=%(refname:short)'])).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const candidate of ['main', 'master', 'trunk']) {
    if (branches.includes(candidate) && candidate !== current) return candidate;
  }
  return branches.find((branch) => branch !== current) ?? 'main';
}

async function scopedChanges(
  projectRoot: string,
  dependencies: Pick<PrdAuditProjectionDependencies, 'makeGitRunner' | 'originDefaultBranch' | 'resolveBase'>,
): Promise<Extract<PrdAuditProjectionResult, { ok: true }>['projection']['changes'] | undefined> {
  const git = dependencies.makeGitRunner(projectRoot);
  const base = await dependencies.resolveBase(git, await discoverLocalBase(git, dependencies.originDefaultBranch));
  const [baseSha, headSha] = await Promise.all([git(['rev-parse', base.ref]), git(['rev-parse', 'HEAD'])]);
  if (baseSha.exitCode !== 0 || headSha.exitCode !== 0) return undefined;
  const mergeBase = await git(['merge-base', baseSha.stdout.trim(), headSha.stdout.trim()]);
  if (mergeBase.exitCode !== 0 || !mergeBase.stdout.trim()) return undefined;
  const range = `${mergeBase.stdout.trim()}..${headSha.stdout.trim()}`;
  const [changes, diff] = await Promise.all([git(['diff', '--numstat', range]), git(['diff', range])]);
  if (changes.exitCode !== 0 || diff.exitCode !== 0) return undefined;
  const excerpts = boundedDiffExcerpts(diff.stdout, range);
  if (excerpts === undefined) return undefined;
  return {
    base: mergeBase.stdout.trim(),
    head: headSha.stdout.trim(),
    changedFiles: parseNumstat(changes.stdout),
    ...excerpts,
  };
}

type WideningOnlyHistory =
  | { readonly kind: 'absent' }
  | {
      readonly decisions: readonly AcceptedWideningDecision[];
      readonly cases: readonly RemediationCasePrdWideningRecord[];
    };
type WideningHistoryResult =
  | { readonly kind: 'available'; readonly history: WideningOnlyHistory }
  | { readonly kind: 'fault'; readonly detail: string };

const WIDENING_CASE_HISTORY_SOURCE = '.pipeline/remediation-cases.json';

function wideningCaseHistoryFault(reason: RemediationCaseStoreFailureReason): WideningHistoryResult {
  if (reason === 'foreign-feature') {
    return {
      kind: 'fault',
      detail: `widening case history at ${WIDENING_CASE_HISTORY_SOURCE} is foreign to the active feature`,
    };
  }
  if (reason === 'unknown-version') {
    return {
      kind: 'fault',
      detail: `widening case history at ${WIDENING_CASE_HISTORY_SOURCE} has an unsupported version`,
    };
  }
  return { kind: 'fault', detail: `widening case history at ${WIDENING_CASE_HISTORY_SOURCE} is corrupt` };
}

async function wideningHistory(projectRoot: string, activeFeature: string): Promise<WideningHistoryResult> {
  const path = join(projectRoot, '.pipeline', 'accepted-widenings.json');
  const source = '.pipeline/accepted-widenings.json';
  let raw: { feature?: { repository?: unknown; feature?: unknown } } | undefined;
  try {
    raw = JSON.parse(await readFile(path, 'utf-8')) as typeof raw;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      return { kind: 'fault', detail: `widening history at ${source} is corrupt` };
  }
  const featureRead = await readRemediationCaseStoreFeature(projectRoot);
  if (!featureRead.ok) return wideningCaseHistoryFault(featureRead.reason);
  if (featureRead.feature !== undefined && featureRead.feature.feature !== activeFeature) {
    return wideningCaseHistoryFault('foreign-feature');
  }
  const cases =
    featureRead.feature === undefined
      ? undefined
      : new RemediationCaseStore(projectRoot, {
          ...featureRead.feature,
          feature: activeFeature,
        });
  if (raw === undefined) {
    if (cases === undefined) return { kind: 'available', history: { kind: 'absent' } };
    const readCases = await cases.read();
    if (!readCases.ok) return wideningCaseHistoryFault(readCases.reason);
    return { kind: 'available', history: { decisions: [], cases: prdWideningCasesForState(readCases.state) } };
  }
  if (typeof raw.feature?.repository !== 'string')
    return { kind: 'fault', detail: `widening history at ${source} is corrupt` };
  const read = await new AcceptedWideningDecisionStore(projectRoot, {
    version: 1,
    repository: raw.feature.repository,
    feature: activeFeature,
  }).read();
  if (read.kind === 'valid') {
    if (cases === undefined) return { kind: 'available', history: { decisions: read.state.decisions, cases: [] } };
    const readCases = await cases.read();
    if (!readCases.ok) return wideningCaseHistoryFault(readCases.reason);
    return {
      kind: 'available',
      history: { decisions: read.state.decisions, cases: prdWideningCasesForState(readCases.state) },
    };
  }
  if (read.kind === 'foreign-feature')
    return { kind: 'fault', detail: `widening history at ${source} is foreign to the active feature` };
  if (read.kind === 'unsupported')
    return { kind: 'fault', detail: `widening history at ${source} has an unsupported version` };
  return { kind: 'fault', detail: `widening history at ${source} is corrupt` };
}

/** Build the engine-owned source projection used by the managed PRD audit. */
export async function buildPrdAuditProjectionCore(
  projectRoot: string,
  featureDesc: string | undefined,
  limitOverrides: Partial<PrdAuditProjectionLimits>,
  dependencies: PrdAuditProjectionDependencies,
  dispatchingAttemptId?: string,
): Promise<PrdAuditProjectionResult> {
  const planPath = await dependencies.resolveFeaturePlanPath(projectRoot, featureDesc);
  if (!planPath) return { ok: false, fault: { dimension: 'plan', detail: 'active plan is unavailable' } };

  let plan: string;
  try {
    plan = await readFile(isAbsolute(planPath) ? planPath : join(projectRoot, planPath), 'utf-8');
  } catch {
    return { ok: false, fault: { dimension: 'plan', detail: 'active plan is unreadable' } };
  }
  const intent = planIntent(plan);
  const storiesRepoPath = await resolveFeatureStoriesRef(
    worktreeManifestSource(projectRoot),
    repoPath(projectRoot, planPath),
    plan,
  );
  if (!intent || !storiesRepoPath)
    return { ok: false, fault: { dimension: 'plan', detail: 'active plan has incomplete audit context' } };

  let stories: string;
  try {
    stories = await readFile(join(projectRoot, storiesRepoPath), 'utf-8');
  } catch {
    return {
      ok: false,
      fault: { source: storiesRepoPath, dimension: 'stories', detail: 'sealed stories are unreadable' },
    };
  }
  const parsedCriteria = criteriaFromStories(stories);
  if (parsedCriteria.malformed.length > 0) {
    return {
      ok: false,
      fault: { source: storiesRepoPath, dimension: 'malformed-criteria', detail: parsedCriteria.malformed.join('; ') },
    };
  }
  const taskBodies = dependencies.parsePlanTaskBodies(plan);
  const doneWhen = dependencies.parsePlanTaskDoneWhen(plan);
  const tasks = [...taskBodies].map(([id, body]) => ({
    id,
    storyIds: dependencies.parsePlanTaskStoryIds(body),
    doneWhen: doneWhen.get(id) ?? [],
  }));
  if (doneWhen.malformedTaskIds.size > 0) {
    return {
      ok: false,
      fault: {
        dimension: 'plan task completion conditions',
        detail: `tasks with malformed Done when blocks: ${[...doneWhen.malformedTaskIds].join(', ')}`,
      },
    };
  }
  const tasksWithoutDoneWhen = tasks.filter((task) => task.doneWhen.length === 0).map((task) => task.id);
  if (tasksWithoutDoneWhen.length > 0) {
    return {
      ok: false,
      fault: {
        dimension: 'plan task completion conditions',
        detail: `tasks missing Done when checks: ${tasksWithoutDoneWhen.join(', ')}`,
      },
    };
  }
  if (parsedCriteria.criteria.length === 0 || tasks.length === 0)
    return {
      ok: false,
      fault: { dimension: 'obligations', detail: 'active stories or plan contain no audit obligations' },
    };

  let coherence: PrdAuditProjection['coherence'] = { kind: 'absent' };
  const coherenceArtifact = await resolveFeatureArtifact(
    worktreeManifestSource(projectRoot),
    basename(planPath, '.md'),
    'coherence',
    async () => [`.docs/coherence/${basename(planPath, '.md')}.md`],
  );
  const coherencePath = coherenceArtifact.paths[0];
  if (
    coherencePath !== undefined &&
    !(coherenceArtifact.origin === 'manifest' && coherenceArtifact.missing.includes(coherencePath))
  ) {
    try {
      const parsed = parseCoherenceArtifact(await readFile(join(projectRoot, coherencePath), 'utf-8'));
      if (!parsed.ok) return { ok: false, fault: { dimension: 'coherence', detail: parsed.reason } };
      coherence = parsed.rows;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        return { ok: false, fault: { dimension: 'coherence', detail: 'active coherence is unreadable' } };
    }
  }

  const context = await dependencies.buildArtifactResolutionContext(projectRoot, { planPath, featureDesc });
  const prdPaths = await dependencies.resolveFeaturePrdPaths(projectRoot, context);
  if (prdPaths.length === 0 && Array.isArray(coherence) && coherence.some((row) => row.rowClass === 'fr')) {
    return { ok: false, fault: { dimension: 'prd', detail: 'active PRD required by coherence is unavailable' } };
  }
  let prd: PrdAuditProjection['prd'] = { kind: 'absent' };
  if (prdPaths.length > 0) {
    const coherenceWaiverArtifact = await resolveFeatureArtifact(
      worktreeManifestSource(projectRoot),
      basename(planPath, '.md'),
      'coherence-waiver',
      async () => [`.docs/coherence-waivers/${basename(planPath, '.md')}.md`],
    );
    const coherenceWaiverPath = coherenceWaiverArtifact.paths[0];
    try {
      const sources = await Promise.all(
        prdPaths.sort().map(async (prdPath) => {
          const source = await readFile(prdPath, 'utf-8');
          return {
            path: repoPath(projectRoot, prdPath),
            requirements: prdRequirements(source),
            intent: prdIntent(source),
          };
        }),
      );
      const first = sources[0]!;
      let waivedRequirements: readonly (PrdAuditRequirementAssociation & { readonly rationale: string })[] = [];
      if (
        coherenceWaiverPath !== undefined &&
        !(
          coherenceWaiverArtifact.origin === 'manifest' && coherenceWaiverArtifact.missing.includes(coherenceWaiverPath)
        )
      ) {
        try {
          const waiver = parseCoherenceWaiverDeclaration(
            await readFile(join(projectRoot, coherenceWaiverPath), 'utf-8'),
          );
          if (waiver) {
            waivedRequirements = waiver.gapIds
              .map((id) => id.toUpperCase())
              .filter((id) => /^FR-\d+[A-Za-z]?$/.test(id))
              .flatMap((requirementId) => {
                const declarations = sources.filter((source) =>
                  source.requirements.some((requirement) => requirement.id.toUpperCase() === requirementId),
                );
                return declarations.length === 1
                  ? [{ path: declarations[0]!.path, requirementId, rationale: waiver.rationale }]
                  : [];
              });
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            return {
              ok: false,
              fault: { dimension: 'coherence-waiver', detail: 'active coherence waiver is unreadable' },
            };
          }
        }
      }
      prd = { sources, path: first.path, requirements: first.requirements, waivedRequirements };
    } catch {
      return { ok: false, fault: { dimension: 'prd', detail: 'active PRD is unreadable' } };
    }
  }
  const criteria = resolveRequirementAssociations(
    parsedCriteria.criteria,
    parsedCriteria.requirementReferencesByStory,
    'sources' in prd ? prd.sources : [],
  );

  let taskStatus: unknown = {};
  try {
    taskStatus = JSON.parse(await readFile(join(projectRoot, '.pipeline', 'task-status.json'), 'utf-8'));
  } catch {
    // Legacy and pre-BUILD projects have no task-status sidecar. Its absence
    // means no explicit unverified close, rather than an audit input fault.
  }
  const [changes, history, lapHistory] = await Promise.all([
    scopedChanges(projectRoot, dependencies),
    wideningHistory(projectRoot, basename(planPath, '.md')),
    readPrdAuditHistory(projectRoot),
  ]);
  if (!changes) return { ok: false, fault: { dimension: 'changes', detail: 'scoped git changes are unavailable' } };
  if (history.kind === 'fault')
    return { ok: false, fault: { dimension: 'history', source: 'widening', detail: history.detail } };
  if (lapHistory.kind === 'unreadable')
    return { ok: false, fault: { dimension: 'history', source: 'history', detail: lapHistory.detail } };
  const taskStatuses = new Map<string, string>();
  if (isObject(taskStatus) && Array.isArray(taskStatus.tasks))
    for (const row of taskStatus.tasks) {
      if (isObject(row) && typeof row.id === 'string' && typeof row.status === 'string')
        taskStatuses.set(row.id, row.status);
    }
  const laps =
    lapHistory.kind === 'present'
      ? lapHistory.value.laps
          .filter((lap) => lap.attemptId !== dispatchingAttemptId)
          .map((lap) => ({
            attemptId: lap.attemptId,
            ordinal: lap.ordinal,
            codeStamp: lap.codeStamp,
            complete: lap.complete,
            passCount: lap.passCount,
            findings: lap.findings.map(({ evidence: _evidence, ...finding }) => finding),
            repairs: lap.repairs.map((repair) => ({
              ...repair,
              taskIds: repair.taskIds.map((id) => ({ id, status: taskStatuses.get(id) ?? 'unknown' })),
            })),
          }))
      : [];
  const widening = history.history;
  const projectedHistory: PrdAuditProjection['history'] =
    !('decisions' in widening) && lapHistory.kind === 'absent'
      ? { kind: 'absent' as const }
      : {
          ...(!('decisions' in widening) ? { decisions: [], cases: [] } : widening),
          laps,
          ...(lapHistory.kind === 'present' && laps.length > 0
            ? { lapHistory: { path: PRD_AUDIT_HISTORY_PATH, digest: prdAuditHistoryDigest(lapHistory.bytes) } }
            : {}),
        };

  // Coverage follows the feature's contribution, not an upstream edit that
  // happens to share a declared file.  A clean replay can legitimately move
  // the base-side hunk while retaining the feature patch byte-for-byte; the
  // per-path diff identity makes that distinction durable for replay reuse.
  const contributionGit = dependencies.makeGitRunner(projectRoot);
  const contributionDigest = async (path: string): Promise<string | undefined> => {
    const result = await contributionGit([
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--binary',
      '--unified=0',
      `${changes.base}..${changes.head}`,
      '--',
      path,
    ]);
    if (result.exitCode !== 0) return undefined;
    const normalized = result.stdout
      .split('\n')
      .filter((line) => !line.startsWith('index '))
      .map((line) => (line.startsWith('@@') ? line.replace(/^@@[^@]*@@/, '@@') : line))
      .join('\n');
    return digest(normalized);
  };
  const supportingDigest = async (path: string): Promise<string | undefined> => {
    const contribution = await contributionDigest(path);
    if (contribution === undefined) return undefined;
    // A task-declared support file which this feature did not edit still
    // participates in the criterion.  Bind its current bytes so an
    // upstream-only change reopens exactly its dependent criteria.  When the
    // feature did contribute to the file, retain the contribution-only
    // identity: an unrelated base-side edit in another hunk must not discard
    // the feature's existing audit authority.
    if (contribution !== digest('')) return contribution;
    try {
      return digest(`current:${await readFile(join(projectRoot, path), 'utf-8')}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return digest(`absent:${path}`);
      return undefined;
    }
  };
  const implementationByTask = new Map<string, readonly { readonly path: string; readonly digest: string }[]>();
  const changedImplementation = changes.changedFiles.filter(
    (file) => /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs)$/.test(file.path) && !isTestPath(file.path),
  );
  for (const task of tasks) {
    const body = taskBodies.get(task.id) ?? '';
    const declared = new Set(
      [...body.matchAll(/(?<![\w-])([\w./-]+\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs))(?![\w-])/g)].map(
        (match) => match[1]!,
      ),
    );
    const sources: { path: string; digest: string }[] = [];
    // Task declarations are the criterion's supporting implementation
    // inventory, not merely a filter over this feature's diff.  Preserve an
    // explicit absent identity so an addition/deletion is observable on the
    // next projection rather than throwing before the audit can assess it.
    for (const path of [...declared].sort()) {
      try {
        const contribution = await supportingDigest(path);
        if (contribution === undefined)
          return {
            ok: false,
            fault: { dimension: 'implementation-dependency', detail: `${path} contribution is unreadable` },
          };
        sources.push({ path, digest: contribution });
      } catch {
        return { ok: false, fault: { dimension: 'implementation-dependency', detail: `${path} is unreadable` } };
      }
    }
    implementationByTask.set(task.id, sources);
  }
  const assignedImplementation = new Set([...implementationByTask.values()].flat().map((entry) => entry.path));
  const unassignableImplementation: { path: string; digest: string }[] = [];
  for (const file of changedImplementation) {
    if (assignedImplementation.has(file.path)) continue;
    const contribution = await contributionDigest(file.path);
    if (contribution === undefined)
      return {
        ok: false,
        fault: { dimension: 'implementation-dependency', detail: `${file.path} contribution is unreadable` },
      };
    unassignableImplementation.push({ path: file.path, digest: contribution });
  }
  const assignment = buildPrdAuditAssignment(
    criteria,
    tasks,
    'sources' in prd ? prd.sources : [],
    implementationByTask,
  );
  const projection: PrdAuditProjection = {
    version: PRD_AUDIT_PROJECTION_VERSION,
    plan: { intent },
    criteria,
    assignment: { ...assignment, ...(unassignableImplementation.length === 0 ? {} : { unassignableImplementation }) },
    tasks,
    unverifiedDoneWhen: dependencies.collectUnverifiedDoneWhenChecks(taskStatus),
    prd,
    coherence,
    changes,
    history: projectedHistory,
  };
  const fault = projectionLimitFault(projection, { ...PRD_AUDIT_PROJECTION_LIMITS, ...limitOverrides });
  if (fault) return fault;
  return { ok: true, projection };
}
