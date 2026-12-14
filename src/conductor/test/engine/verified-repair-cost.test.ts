import { describe, expect, it, vi } from 'vitest';

import type { CostRollup } from '../../src/engine/cost-rollup.js';
import {
  captureFeatureCostCheckpoint,
  decideVerifiedRepairCost,
  type VerifiedRepairCostDependencies,
} from '../../src/engine/verified-repair-cost.js';

// Covers: task:7
describe('verified repair cost evidence', () => {
  function rollup(overrides: Partial<CostRollup> = {}): CostRollup {
    return {
      tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
      costUsd: 0,
      dispatches: 1,
      retries: 0,
      halts: 0,
      unmetered: { count: 0, durationMs: 0 },
      costUnmetered: { count: 0 },
      readErrors: 0,
      ...overrides,
    };
  }

  function dependencies(history: string, cost: CostRollup): VerifiedRepairCostDependencies {
    return {
      readEventHistory: vi.fn(async () => history),
      computeCostRollup: vi.fn(async () => cost),
    };
  }

  it('accepts a fully metered total strictly below the configured threshold', async () => {
    const deps = dependencies('{"type":"provider_attempt"}\n', rollup({ costUsd: 9.99 }));

    await expect(decideVerifiedRepairCost({ worktreeRoot: '/feature', thresholdUsd: 10 }, deps)).resolves.toMatchObject(
      {
        kind: 'eligible',
        costUsd: 9.99,
        checkpoint: { byteLength: expect.any(Number), sha256: expect.any(String) },
      },
    );
  });

  it('accepts an appended event prefix but rejects a replaced, shortened, or previously unavailable prefix', async () => {
    let history = 'first durable event\n';
    const deps = {
      readEventHistory: vi.fn(async () => history),
      computeCostRollup: vi.fn(async () => rollup({ costUsd: 0 })),
    } satisfies VerifiedRepairCostDependencies;
    const baseline = await captureFeatureCostCheckpoint('/feature', deps);

    history += 'later metered event\n';
    await expect(
      decideVerifiedRepairCost(
        {
          worktreeRoot: '/feature',
          thresholdUsd: 10,
          previousCheckpoint: baseline,
        },
        deps,
      ),
    ).resolves.toMatchObject({ kind: 'eligible' });

    history = 'replacement event\n';
    await expect(
      decideVerifiedRepairCost(
        {
          worktreeRoot: '/feature',
          thresholdUsd: 10,
          previousCheckpoint: baseline,
        },
        deps,
      ),
    ).resolves.toEqual({ kind: 'unavailable' });
    await expect(
      decideVerifiedRepairCost(
        {
          worktreeRoot: '/feature',
          thresholdUsd: 10,
          previousCheckpoint: { kind: 'unavailable' },
        },
        deps,
      ),
    ).resolves.toEqual({ kind: 'unavailable' });
  });

  it.each([
    [0, 'eligible'],
    [9.99, 'eligible'],
    [10, 'threshold-reached'],
    [10.01, 'threshold-reached'],
  ] as const)('decides $%s against a $10 threshold without rounding', async (costUsd, kind) => {
    await expect(
      decideVerifiedRepairCost(
        { worktreeRoot: '/feature', thresholdUsd: 10 },
        dependencies('metered\n', rollup({ costUsd })),
      ),
    ).resolves.toMatchObject({ kind, costUsd });
  });

  it.each([
    rollup({ dispatches: 0 }),
    rollup({ costUsd: Number.NaN }),
    rollup({ unmetered: { count: 1, durationMs: 0 } }),
    rollup({ costUnmetered: { count: 1 } }),
    rollup({ readErrors: 1 }),
  ])('refuses absent, invalid, or incomplete cost evidence', async (cost) => {
    await expect(
      decideVerifiedRepairCost({ worktreeRoot: '/feature', thresholdUsd: 10 }, dependencies('history\n', cost)),
    ).resolves.toEqual({ kind: 'unavailable' });
  });

  it('does not read history without a threshold and rejects all measured cost at zero', async () => {
    const deps = dependencies('history\n', rollup({ costUsd: 0 }));

    await expect(
      decideVerifiedRepairCost({ worktreeRoot: '/feature', thresholdUsd: undefined }, deps),
    ).resolves.toEqual({
      kind: 'not-configured',
    });
    expect(deps.readEventHistory).not.toHaveBeenCalled();
    expect(deps.computeCostRollup).not.toHaveBeenCalled();

    await expect(decideVerifiedRepairCost({ worktreeRoot: '/feature', thresholdUsd: 0 }, deps)).resolves.toMatchObject({
      kind: 'threshold-reached',
      costUsd: 0,
    });
  });
});
