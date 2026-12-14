// Covers: task:3
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { renderDaemonEvent } from '../../src/daemon-cli.js';
import { EVENT_SINKS } from '../../src/engine/event-sinks.js';
import { withFeatureEventPersistence } from '../../src/engine/event-persister.js';
import type { ConductorEvent } from '../../src/types/events.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const warningEvent = {
  type: 'provider_dead_turn',
  step: 'build',
  provider: 'codex',
  attemptId: 'dispatch-1:build:1',
  action: 'warn',
  idleMinutes: 15,
  cpuSeconds: 3.25,
  lastOutputAt: '2026-12-13T12:00:00.000Z',
} as ConductorEvent;

describe('provider_dead_turn event', () => {
  it('renders a warning with its provider, idle evidence, and action', () => {
    const lines: string[] = [];

    renderDaemonEvent(warningEvent, (line) => lines.push(line));

    expect(lines.join('\n')).toContain('build');
    expect(lines.join('\n')).toContain('codex');
    expect(lines.join('\n')).toContain('15');
    expect(lines.join('\n')).toMatch(/no output/i);
    expect(lines.join('\n')).toMatch(/no CPU activity/i);
    expect(lines.join('\n')).toContain('warn');
    expect(lines.join('\n')).toContain('cumulative process-tree CPU seconds');
  });

  it('renders unavailable CPU evidence without claiming CPU inactivity', () => {
    const lines: string[] = [];
    renderDaemonEvent({ ...warningEvent, action: 'unavailable' } as ConductorEvent, (line) => lines.push(line));
    expect(lines.join('\n')).toMatch(/CPU usage could not be measured/i);
    expect(lines.join('\n')).toMatch(/will not be ended/i);
    expect(lines.join('\n')).not.toMatch(/no CPU activity/i);
  });

  it('persists the dead-turn payload unchanged through the feature event spine', async () => {
    const root = await mkdtemp(join(tmpdir(), 'provider-dead-turn-event-'));
    roots.push(root);

    await withFeatureEventPersistence({
      worktreePath: root,
      globalEvents: new ConductorEventEmitter(),
      run: async (events) => {
        await events.emit(warningEvent);
      },
    });

    const events = (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events).toContainEqual(
      expect.objectContaining({
        step: 'build',
        provider: 'codex',
        attemptId: 'dispatch-1:build:1',
        action: 'warn',
        idleMinutes: 15,
        cpuSeconds: 3.25,
      }),
    );
  });

  it('declares provider dead turns as rendered and persisted', () => {
    expect(EVENT_SINKS.provider_dead_turn).toMatchObject({ render: true, persist: true });
  });
});
