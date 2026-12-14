// Covers: task:6
import { describe, expect, it, vi } from 'vitest';

import { ClaudeProvider } from '../../src/execution/claude-provider.js';
import { CodexProvider } from '../../src/execution/codex-provider.js';
import type { InvokeOptions } from '../../src/execution/llm-provider.js';
import { PiProvider, type PiEnvironment } from '../../src/execution/pi-provider.js';

const noGuard = async () => '';
const baseOptions: InvokeOptions = {
  prompt: 'Implement the requested change.',
  sessionId: 'spawn-pid-session',
  resume: false,
  interactive: true,
  reviewDispatch: true,
};

function completeProcess(pid?: number) {
  return Object.assign(Promise.resolve({ stdout: 'done', stderr: '', exitCode: 0, failed: false }), {
    pid,
    kill: vi.fn(),
  });
}

function piEnvironment(): PiEnvironment {
  const harnessPath = '/home/agent/.agents/skills/HARNESS.md';
  return {
    stat: async (path) => {
      if (path === harnessPath) return { isFile: () => true, isDirectory: () => false };
      throw new Error(`ENOENT: ${path}`);
    },
    access: async () => {},
    env: {},
    homeDir: () => '/home/agent',
    cwd: () => '/workspace',
  };
}

function completePiProcess(pid?: number) {
  return Object.assign(
    Promise.resolve({
      stdout: JSON.stringify({
        type: 'message_end',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Completed.' }] },
      }),
      stderr: '',
      exitCode: 0,
    }),
    { pid, kill: vi.fn() },
  );
}

describe('provider spawn process-id observations', () => {
  // Covers: task:6
  it('reports the Claude subprocess process id once at spawn', async () => {
    const onSpawn = vi.fn();
    const provider = new ClaudeProvider(noGuard, undefined, () => completeProcess(101) as never);

    await provider.invoke({ ...baseOptions, onSpawn });

    expect(onSpawn).toHaveBeenCalledExactlyOnceWith(101);
  });

  // Covers: task:6
  it('reports the Codex subprocess process id once at spawn', async () => {
    const onSpawn = vi.fn();
    const provider = new CodexProvider(noGuard, undefined, 'codex', undefined, () => completeProcess(202) as never);

    await provider.invoke({ ...baseOptions, onSpawn });

    expect(onSpawn).toHaveBeenCalledExactlyOnceWith(202);
  });

  // Covers: task:6
  it('reports the Pi subprocess process id once at spawn', async () => {
    const onSpawn = vi.fn();
    const provider = new PiProvider(noGuard, 'pi', () => completePiProcess(303), piEnvironment());

    await provider.invoke({ ...baseOptions, onSpawn });

    expect(onSpawn).toHaveBeenCalledExactlyOnceWith(303);
  });

  // Covers: task:6
  it('reports an absent process id without changing the provider result', async () => {
    const onSpawn = vi.fn();
    const provider = new ClaudeProvider(noGuard, undefined, () => completeProcess() as never);

    await expect(provider.invoke({ ...baseOptions, onSpawn })).resolves.toMatchObject({
      success: true,
      output: 'done',
    });
    expect(onSpawn).toHaveBeenCalledExactlyOnceWith(undefined);
  });
});
