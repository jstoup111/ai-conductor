import type { InvokeOptions } from './llm-provider.js';

type ObservableSubprocess = {
  pid?: number;
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
};

/**
 * Attach watchdog-only subprocess observations without giving observers any
 * authority over provider parsing, completion, or cancellation.
 */
export function observeSubprocess(
  subprocess: ObservableSubprocess,
  options: Pick<InvokeOptions, 'onActivity' | 'onSpawn'>,
): void {
  try {
    options.onSpawn?.(subprocess.pid);
  } catch {
    // Observation is best effort and must not affect provider execution.
  }
  const reportActivity = () => {
    try {
      options.onActivity?.();
    } catch {
      // Observation is best effort and must not affect provider execution.
    }
  };
  try {
    subprocess.stdout?.on('data', reportActivity);
  } catch {
    // A broken stdout observer must not prevent stderr observation.
  }
  try {
    subprocess.stderr?.on('data', reportActivity);
  } catch {
    // Observation is best effort and must not affect provider execution.
  }
}
