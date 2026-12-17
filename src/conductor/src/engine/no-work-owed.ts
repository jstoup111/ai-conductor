import type { StepName } from '../types/index.js';
import type { CompletionContext, CompletionResult } from './artifacts.js';
import type { ChildId } from './child-context.js';

export type NoWorkOwedResult =
  { readonly kind: 'no-work-owed' } | { readonly kind: 'work-present'; readonly reasons: readonly string[] };

export interface NoWorkOwedReaderInput {
  readonly projectRoot: string;
  readonly planPath?: string;
  readonly activeChild?: ChildId;
  readonly completionContext?: CompletionContext;
}

export interface NoWorkOwedReaders {
  readonly checkCompletion: (input: NoWorkOwedReaderInput & { readonly step: StepName }) => Promise<CompletionResult>;
  readonly readEligibleBuildCase: (input: NoWorkOwedReaderInput) => Promise<string | null>;
  readonly readTasklessObligation: (input: NoWorkOwedReaderInput) => Promise<string | null>;
  readonly readPendingRepair: (input: NoWorkOwedReaderInput) => Promise<string | null>;
  readonly readPendingBuildKickback: (input: NoWorkOwedReaderInput) => Promise<string | null>;
  readonly readRawTaskStatus: (input: NoWorkOwedReaderInput) => Promise<string | null>;
  readonly readUncommittedCompletedTasks: (input: NoWorkOwedReaderInput) => Promise<string | null>;
}

export interface NoWorkOwedInput extends NoWorkOwedReaderInput {
  readonly readers: NoWorkOwedReaders;
}

/**
 * Conservatively decides whether BUILD has no remaining engine-owned work.
 * It owns no persistence: callers decide how a no-work result is settled.
 */
export async function checkNoWorkOwed(input: NoWorkOwedInput): Promise<NoWorkOwedResult> {
  const readerInput: NoWorkOwedReaderInput = {
    projectRoot: input.projectRoot,
    ...(input.planPath === undefined ? {} : { planPath: input.planPath }),
    ...(input.activeChild === undefined ? {} : { activeChild: input.activeChild }),
    ...(input.completionContext === undefined ? {} : { completionContext: input.completionContext }),
  };
  if (readerInput.completionContext !== undefined && readerInput.completionContext.planPath === undefined) {
    return { kind: 'work-present', reasons: ['active BUILD plan is unresolved'] };
  }
  let rawStatus: string | null;
  try {
    rawStatus = await input.readers.readRawTaskStatus(readerInput);
  } catch {
    return { kind: 'work-present', reasons: ['BUILD state was unreadable'] };
  }
  if (rawStatus !== null) return { kind: 'work-present', reasons: [rawStatus] };
  let completion: CompletionResult;
  try {
    completion = await input.readers.checkCompletion({ ...readerInput, step: 'build' });
  } catch {
    return { kind: 'work-present', reasons: ['BUILD state was unreadable'] };
  }
  if (!completion.done) {
    return { kind: 'work-present', reasons: [completion.reason ?? 'BUILD completion is unreadable'] };
  }

  let obligations: readonly (string | null)[];
  try {
    obligations = await Promise.all([
      input.readers.readEligibleBuildCase(readerInput),
      input.readers.readTasklessObligation(readerInput),
      input.readers.readPendingRepair(readerInput),
      input.readers.readPendingBuildKickback(readerInput),
    ]);
  } catch {
    return { kind: 'work-present', reasons: ['BUILD state was unreadable'] };
  }
  const reasons = obligations.filter((reason): reason is string => reason !== null);
  if (reasons.length > 0) return { kind: 'work-present', reasons };
  try {
    const uncommitted = await input.readers.readUncommittedCompletedTasks(readerInput);
    return uncommitted === null ? { kind: 'no-work-owed' } : { kind: 'work-present', reasons: [uncommitted] };
  } catch {
    return { kind: 'work-present', reasons: ['BUILD state was unreadable'] };
  }
}
