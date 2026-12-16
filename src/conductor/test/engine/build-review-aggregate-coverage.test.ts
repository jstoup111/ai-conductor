import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';

import { captureBuildReviewAggregateCoverage } from '../../src/engine/build-review-aggregate-coverage.js';
import { resolveBuildReviewConfig } from '../../src/engine/resolved-config.js';
import { compareReviewCoverage } from '../../src/engine/review-coverage.js';

const inventory = {
  scope: { feature: 'aggregate-binding' },
  base: 'a'.repeat(40),
  head: 'b'.repeat(40),
  units: [
    { key: 'security:src/example.ts:0:hash', references: [{ kind: 'artifact' as const, value: 'src/example.ts' }] },
  ],
};

function binding(
  config: Parameters<typeof resolveBuildReviewConfig>[0],
  stamp = '123456789abc',
  contentSuffix = 'unchanged',
) {
  const catalog = resolveBuildReviewConfig(config).catalog;
  const coverage = captureBuildReviewAggregateCoverage({
    inventory,
    attempt: 'lap-1',
    engineContentStamp: stamp,
    catalog,
    contentDigests: new Map(
      catalog.map((entry) => [
        entry.id,
        `sha256:${createHash('sha256').update(`${entry.id}:${contentSuffix}`).digest('hex')}`,
      ]),
    ),
  });
  if (!coverage) throw new Error('fixture did not produce aggregate coverage');
  return coverage;
}

describe('build-review aggregate coverage binding', () => {
  it('round-trips an unchanged built-in and custom declaration, while binding the complete declaration and engine stamp', () => {
    const base = {
      build_review: {
        custom_rubrics: {
          custom: {
            enabled: true,
            skill: 'review-custom',
            question: 'Does this protect the boundary?',
            source: 'project' as const,
            resources: ['references/boundary.md'],
          },
        },
      },
    };
    const written = binding(base);
    expect(compareReviewCoverage(written, binding(base))).toMatchObject({ kind: 'available' });

    for (const changed of [
      {
        ...base,
        build_review: {
          custom_rubrics: { custom: { ...base.build_review.custom_rubrics.custom, question: 'Is this safe?' } },
        },
      },
      {
        ...base,
        build_review: {
          custom_rubrics: { custom: { ...base.build_review.custom_rubrics.custom, source: 'global' as const } },
        },
      },
      {
        ...base,
        build_review: {
          custom_rubrics: {
            custom: { ...base.build_review.custom_rubrics.custom, resources: ['references/other.md'] },
          },
        },
      },
    ]) {
      expect(compareReviewCoverage(written, binding(changed))).toEqual({ kind: 'full-verification-due' });
    }
    expect(compareReviewCoverage(written, binding(base, 'abcdef123456'))).toEqual({ kind: 'full-verification-due' });
    expect(compareReviewCoverage(written, binding(base, '123456789abc', 'changed-policy-bytes'))).toEqual({
      kind: 'full-verification-due',
    });
  });
});
