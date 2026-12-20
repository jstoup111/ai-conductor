// Covers: task:5
import { describe, expect, it } from 'vitest';
import { extractProposedPolicyQuantity } from '../../src/engine/prd-policy-quantity.js';

describe('proposed PRD policy quantities', () => {
  it('selects the destination quantity for the matched setting across normal and hyphenated forms', () => {
    expect(
      extractProposedPolicyQuantity('Increase task allowance from 10 tasks to 20 tasks.', 'task allowance'),
    ).toEqual({ proposed: 20, unit: 'tasks' });
    expect(extractProposedPolicyQuantity('Increase task allowance from 10-task to 20-task.', 'task allowance')).toEqual(
      { proposed: 20, unit: 'tasks' },
    );
  });

  it('does not compare a quantity from another setting or an ambiguous proposal', () => {
    expect(
      extractProposedPolicyQuantity('Increase timeout from 10 minutes to 20 minutes.', 'task allowance'),
    ).toBeUndefined();
    expect(
      extractProposedPolicyQuantity('Set task allowance to 20 tasks or 30 tasks.', 'task allowance'),
    ).toBeUndefined();
  });

  it('extracts the governed quantity from a compound finding without borrowing another behavior', () => {
    expect(
      extractProposedPolicyQuantity(
        'Increase task allowance from 10 tasks to 20 tasks; add an unsupported startup banner.',
        'task allowance',
      ),
    ).toEqual({ proposed: 20, unit: 'tasks' });
    expect(
      extractProposedPolicyQuantity(
        'Increase task allowance from 10 tasks to 20 tasks; increase task allowance from 20 tasks to 30 tasks.',
        'task allowance',
      ),
    ).toBeUndefined();
  });
});
