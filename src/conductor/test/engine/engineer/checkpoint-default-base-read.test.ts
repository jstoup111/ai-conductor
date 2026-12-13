// Regression for #3798: the checkpoint adapter read the default branch under
// `pull-request.read`, which the closed read registry refuses for `repo view`,
// so no first checkpoint could ever open its draft spec PR.
import { describe, expect, it, vi } from 'vitest';
import { ConductorEventEmitter } from '../../../src/engine/conductor-event-emitter.js';
import { checkpointPublication } from '../../../src/engine/engineer-cli.js';

describe('compose checkpoint draft PR base (#3798)', () => {
  it('reads the default branch through the production adapter without a tracker refusal', async () => {
    const gh = vi.fn(async (_args: string[]) => ({ stdout: JSON.stringify({ defaultBranchRef: { name: 'trunk' } }) }));
    const git = vi.fn(async () => ({ stdout: '', stderr: '', exitCode: 0 }));
    const publication = checkpointPublication(
      { remote: 'https://github.com/acme/widgets.git', canonicalPath: '/fixture' },
      'spec/demo',
      '/fixture',
      gh,
      git,
      new ConductorEventEmitter(),
      async () => {},
    );

    await expect(publication.resolveDefaultBase?.()).resolves.toBe('trunk');

    expect(gh.mock.calls.map(([args]) => args)).toEqual([
      ['repo', 'view', 'acme/widgets', '--json', 'defaultBranchRef'],
    ]);
    expect(git).not.toHaveBeenCalled();
  });
});
