import type { ResolvedProviderDeadTurnConfig } from './config.js';
import type { ProcessTreeCpuSampler } from './process-tree-cpu.js';

export type DeadTurnAction = 'warn' | 'end_attempt' | 'unavailable';

export interface DeadTurnObservation {
  action: DeadTurnAction;
  idleMinutes: number;
  cpuSeconds: number;
  lastOutputAt?: string;
}

export interface DeadTurnMonitorOptions {
  config: ResolvedProviderDeadTurnConfig;
  sampler: ProcessTreeCpuSampler;
  onEvent: (observation: DeadTurnObservation, watched: DeadTurnWatchedCandidate | undefined) => void;
  onEndAttempt: (observation: DeadTurnObservation) => void;
  now?: () => number;
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
}

export interface DeadTurnWatchedCandidate {
  provider: string;
  attemptId: string;
}

/** Per-invocation monitor for a provider that is simultaneously silent and CPU-idle. */
export class DeadTurnMonitor {
  private readonly now: () => number;
  private readonly startInterval: typeof setInterval;
  private readonly stopInterval: typeof clearInterval;
  private timer: ReturnType<typeof setInterval> | undefined;
  private processId: number | undefined;
  private idleSince = 0;
  private lastOutputAt: number | undefined;
  private lastSample: { cpuSeconds: number; at: number } | undefined;
  private processGeneration = 0;
  private watched: DeadTurnWatchedCandidate | undefined;
  /** The generation currently sampling; prevents an older poll replacing a newer baseline. */
  private sampleInFlightForGeneration: number | undefined;
  private warned = false;
  private ended = false;
  private unavailable = false;

  constructor(private readonly options: DeadTurnMonitorOptions) {
    this.now = options.now ?? Date.now;
    this.startInterval = options.setInterval ?? setInterval;
    this.stopInterval = options.clearInterval ?? clearInterval;
  }

  spawned(
    processId: number | undefined,
    watched: DeadTurnWatchedCandidate = { provider: 'unknown', attemptId: 'unknown' },
  ): void {
    if (!this.options.config.enabled) return;
    this.processId = processId;
    this.watched = watched;
    this.processGeneration += 1;
    this.sampleInFlightForGeneration = undefined;
    // Spawn is the zero-CPU baseline, so the idle clock begins immediately.
    this.lastSample = { cpuSeconds: 0, at: this.now() };
    this.lastOutputAt = undefined;
    this.unavailable = false;
    this.restartIdleClock();
    if (this.timer === undefined) {
      this.timer = this.startInterval(() => {
        void this.poll();
      }, this.options.config.poll_seconds * 1_000);
    }
  }

  activity(): void {
    if (this.timer === undefined) return;
    this.lastOutputAt = this.now();
    this.restartIdleClock();
  }

  stop(): void {
    if (this.timer !== undefined) this.stopInterval(this.timer);
    this.timer = undefined;
  }

  /** End one candidate's watch before a fallback is allowed to begin. */
  candidateClosed(): void {
    this.stop();
    this.processId = undefined;
    this.watched = undefined;
    this.lastSample = undefined;
    this.lastOutputAt = undefined;
    this.processGeneration += 1;
    this.sampleInFlightForGeneration = undefined;
    this.warned = false;
    this.ended = false;
    this.unavailable = false;
  }

  private async poll(): Promise<void> {
    if (this.timer === undefined || this.ended) return;
    if (this.processId === undefined) {
      this.reportUnavailable();
      return;
    }
    const processId = this.processId;
    const processGeneration = this.processGeneration;
    if (this.sampleInFlightForGeneration === processGeneration) return;
    this.sampleInFlightForGeneration = processGeneration;
    const at = this.now();
    const config = this.options.config;
    if (!config.enabled) return;
    let sample: Awaited<ReturnType<ProcessTreeCpuSampler['sample']>>;
    try {
      sample = await this.options.sampler.sample(processId);
    } finally {
      if (this.sampleInFlightForGeneration === processGeneration) this.sampleInFlightForGeneration = undefined;
    }
    if (this.timer === undefined || this.ended || processGeneration !== this.processGeneration) return;
    if (sample === 'unknown') {
      this.restartIdleClock();
      this.reportUnavailable();
      return;
    }

    const previous = this.lastSample;
    // A long scheduling gap is normally host suspend, not evidence that the
    // provider was idle.  Keep this sample only as the fresh baseline for the
    // next ordinary tick; it must not immediately produce a warning or end.
    if (previous !== undefined && at - previous.at > config.poll_seconds * 3_000) {
      this.lastSample = { cpuSeconds: sample, at };
      this.restartIdleClock();
      return;
    }
    this.lastSample = { cpuSeconds: sample, at };
    if (previous !== undefined) {
      const elapsedSeconds = (at - previous.at) / 1_000;
      const growth = sample - previous.cpuSeconds;
      if (growth < 0 || growth >= (elapsedSeconds * config.max_cpu_percent) / 100) {
        this.restartIdleClock();
        return;
      }
    }
    this.evaluate(at, sample);
  }

  private evaluate(at: number, cpuSeconds: number): void {
    const config = this.options.config;
    if (!config.enabled) return;
    const idleMinutes = (at - this.idleSince) / 60_000;
    const observation = (): DeadTurnObservation => ({
      action: 'warn',
      idleMinutes,
      cpuSeconds,
      ...(this.lastOutputAt === undefined ? {} : { lastOutputAt: new Date(this.lastOutputAt).toISOString() }),
    });
    if (!this.warned && idleMinutes >= config.warn_after_minutes) {
      this.warned = true;
      this.options.onEvent(observation(), this.watched);
    }
    if (this.warned && config.end_after_minutes !== undefined && idleMinutes >= config.end_after_minutes) {
      this.ended = true;
      const ended = { ...observation(), action: 'end_attempt' as const };
      this.options.onEvent(ended, this.watched);
      this.options.onEndAttempt(ended);
    }
  }

  private restartIdleClock(): void {
    this.idleSince = this.now();
    this.warned = false;
  }

  private reportUnavailable(): void {
    if (this.unavailable || this.timer === undefined) return;
    this.unavailable = true;
    this.options.onEvent(
      {
        action: 'unavailable',
        idleMinutes: 0,
        cpuSeconds: 0,
        ...(this.lastOutputAt === undefined ? {} : { lastOutputAt: new Date(this.lastOutputAt).toISOString() }),
      },
      this.watched,
    );
  }
}
