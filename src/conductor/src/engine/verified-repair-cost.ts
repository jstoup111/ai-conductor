import { createHash } from 'node:crypto';

import { computeCostRollup, readFeatureEventHistory, type CostRollup } from './cost-rollup.js';

/** Immutable identity for the exact event-log prefix used during settlement. */
export type FeatureCostCheckpoint =
  | { readonly kind: 'available'; readonly byteLength: number; readonly sha256: string }
  | { readonly kind: 'unavailable' };

type AvailableFeatureCostCheckpoint = Extract<FeatureCostCheckpoint, { readonly kind: 'available' }>;

export interface VerifiedRepairCostDependencies {
  readEventHistory?: (worktreeRoot: string) => Promise<string>;
  computeCostRollup?: (worktreeRoot: string) => Promise<CostRollup>;
}

export type VerifiedRepairCostDecision =
  | { readonly kind: 'not-configured' }
  | {
      readonly kind: 'eligible';
      readonly costUsd: number;
      readonly checkpoint: FeatureCostCheckpoint & { readonly kind: 'available' };
    }
  | {
      readonly kind: 'threshold-reached';
      readonly costUsd: number;
      readonly checkpoint: FeatureCostCheckpoint & { readonly kind: 'available' };
    }
  | { readonly kind: 'unavailable' };

export interface DecideVerifiedRepairCostInput {
  readonly worktreeRoot: string;
  /** Undefined means ordinary work: never inspect cost history. */
  readonly thresholdUsd: number | undefined;
  /** The ordinary settlement's retained event prefix, if any. */
  readonly previousCheckpoint?: FeatureCostCheckpoint;
}

function checkpointFor(history: string): AvailableFeatureCostCheckpoint {
  const bytes = Buffer.from(history);
  return {
    kind: 'available',
    byteLength: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

async function readCheckpoint(
  worktreeRoot: string,
  readEventHistory: NonNullable<VerifiedRepairCostDependencies['readEventHistory']>,
): Promise<{ readonly history: string; readonly checkpoint: AvailableFeatureCostCheckpoint } | undefined> {
  try {
    const history = await readEventHistory(worktreeRoot);
    return { history, checkpoint: checkpointFor(history) };
  } catch {
    return undefined;
  }
}

function matchesPrefix(history: string, checkpoint: FeatureCostCheckpoint): boolean {
  if (checkpoint.kind !== 'available') return false;
  const bytes = Buffer.from(history);
  if (bytes.byteLength < checkpoint.byteLength) return false;
  return createHash('sha256').update(bytes.subarray(0, checkpoint.byteLength)).digest('hex') === checkpoint.sha256;
}

/** Refuse checkpoint rollover unless both retained prefixes still name one history. */
export async function checkpointsAreContinuous(
  worktreeRoot: string,
  previous: FeatureCostCheckpoint | undefined,
  next: FeatureCostCheckpoint | undefined,
  dependencies: VerifiedRepairCostDependencies = {},
): Promise<boolean> {
  if (previous === undefined) return true;
  if (next === undefined) return false;
  const snapshot = await readCheckpoint(worktreeRoot, dependencies.readEventHistory ?? readFeatureEventHistory);
  return snapshot !== undefined && matchesPrefix(snapshot.history, previous) && matchesPrefix(snapshot.history, next);
}

/** Capture an ordinary settlement's event prefix without inventing a cost total. */
export async function captureFeatureCostCheckpoint(
  worktreeRoot: string,
  dependencies: VerifiedRepairCostDependencies = {},
): Promise<FeatureCostCheckpoint> {
  const snapshot = await readCheckpoint(worktreeRoot, dependencies.readEventHistory ?? readFeatureEventHistory);
  return snapshot?.checkpoint ?? { kind: 'unavailable' };
}

function isCompleteRecordedCost(rollup: CostRollup): boolean {
  return (
    rollup.dispatches > 0 &&
    rollup.readErrors === 0 &&
    rollup.unmetered.count === 0 &&
    (rollup.costUnmetered?.count ?? 0) === 0 &&
    Number.isFinite(rollup.costUsd)
  );
}

/**
 * Decide whether a configured threshold permits the proposed exception. The
 * event log is fenced before and after rollup so the cost and checkpoint share
 * one stable history snapshot.
 */
export async function decideVerifiedRepairCost(
  input: DecideVerifiedRepairCostInput,
  dependencies: VerifiedRepairCostDependencies = {},
): Promise<VerifiedRepairCostDecision> {
  if (input.thresholdUsd === undefined) return { kind: 'not-configured' };

  const readEventHistory = dependencies.readEventHistory ?? readFeatureEventHistory;
  const before = await readCheckpoint(input.worktreeRoot, readEventHistory);
  if (!before || !matchesPrefix(before.history, before.checkpoint)) return { kind: 'unavailable' };
  if (input.previousCheckpoint !== undefined && !matchesPrefix(before.history, input.previousCheckpoint)) {
    return { kind: 'unavailable' };
  }

  let rollup: CostRollup;
  try {
    rollup = await (dependencies.computeCostRollup ?? computeCostRollup)(input.worktreeRoot);
  } catch {
    return { kind: 'unavailable' };
  }
  const after = await readCheckpoint(input.worktreeRoot, readEventHistory);
  if (
    !after ||
    after.checkpoint.sha256 !== before.checkpoint.sha256 ||
    after.checkpoint.byteLength !== before.checkpoint.byteLength
  ) {
    return { kind: 'unavailable' };
  }
  if (!isCompleteRecordedCost(rollup)) return { kind: 'unavailable' };

  return rollup.costUsd < input.thresholdUsd
    ? { kind: 'eligible', costUsd: rollup.costUsd, checkpoint: after.checkpoint }
    : { kind: 'threshold-reached', costUsd: rollup.costUsd, checkpoint: after.checkpoint };
}
