/**
 * Concurrent group core — shared types and domain-integrity primitives for
 * the engine's concurrent group executor.
 *
 * See ADRs:
 * - .docs/decisions/adr-2026-07-10-concurrent-group-core.md
 * - .docs/decisions/adr-2026-07-10-validation-group-join.md
 *
 * This module defines the branch-outcome discriminated union, the group
 * member/result shapes, the exhaustive classify helper, the concurrency
 * semaphore, and the per-branch skill executor (`runGroupBranch`). Abort
 * handling (Task 8) is threaded through both `runWithConcurrency` and
 * `runGroupBranch`. Task 9 threads the SERIAL loop's stale-marker sweep
 * (`sweepStaleReviewArtifacts`, artifacts.ts) through per-member, scoped to
 * that member's own step name — so sweeping branch A's leftover marker can
 * never touch branch B's.
 */

import type { ReviewHistoryFault } from './review-evidence.js';
import { v4 as uuidv4 } from 'uuid';
import type { StepName, ConductState } from '../types/index.js';
import type { StepRunResult, StepRunOptions } from './step-runner-types.js';
import { sweepStaleReviewArtifacts } from './artifacts.js';
import type { ConductorEvent, ExecutionContext } from '../types/events.js';
import type { HarnessConfig } from '../types/config.js';
import type { ProviderSessionScope } from './provider-session.js';
import type { AuthenticationReadiness } from '../execution/llm-provider.js';
import type { ObservedInterval } from '../execution/observed-interval.js';
import type { ProviderAvailability } from './provider-availability.js';
import { createRateLimitWaitBound } from './rate-limit-wait-bound.js';
import { observeRateLimitWait } from './rate-limit-observation.js';

/** The three possible verdicts a validator branch can produce. */
export type Verdict = 'pass' | 'fail' | 'blocked';

/**
 * A branch reached a verdict (PASS/FAIL/BLOCKED) — the normal, expected
 * terminal state of a validator branch.
 */
export interface VerdictOutcome {
  kind: 'verdict';
  verdict: Verdict;
  authentication?: AuthenticationReadiness;
  observedIntervals?: readonly ObservedInterval[];
}

/**
 * A branch exhausted its retries without ever producing a verdict — an
 * infra-shaped failure. Per adr-2026-07-10-validation-group-join.md, this
 * is NOT the same thing as a skipped branch: a no-verdict outcome fails the
 * whole group through the normal step-failure path (halt), while a skipped
 * branch is an intentional, expected non-dispatch.
 */
export interface NoVerdictOutcome {
  kind: 'no-verdict';
  reason: string;
  authentication?: AuthenticationReadiness;
  observedIntervals?: readonly ObservedInterval[];
}

/** A deterministic as-built precondition fault that must bypass retry policy. */
export interface MechanicalFaultOutcome {
  kind: 'mechanical-fault';
  reason: string;
  /** Unavailable review history is an operator decision, not a mechanical retry. */
  reviewHistory?: ReviewHistoryFault;
  authentication?: AuthenticationReadiness;
  observedIntervals?: readonly ObservedInterval[];
}

/** A provider denied a required action under its unattended permission policy. */
export interface PermissionDeniedOutcome {
  kind: 'permission-denied';
  provider: string;
  reason: string;
  authentication?: Pick<AuthenticationReadiness, 'provider' | 'source' | 'state'>;
  observedIntervals?: readonly ObservedInterval[];
}

/**
 * A branch was not dispatched at all (member skip rules — tier/track/
 * feature-type/skipWhenSkipped). Distinct from NoVerdictOutcome: skipped is
 * an intentional non-dispatch, no-verdict is a failure after dispatch.
 */
export interface SkippedOutcome {
  kind: 'skipped';
}

/** A member stopped between attempts because its feature was operator-parked. */
export interface ParkedOutcome {
  kind: 'parked';
  /** The retry admission that observed the park (group members park only on retry). */
  attempt?: number;
}

/**
 * The outcome of a single group branch. A discriminated union — never
 * boolean flags — so that every consumer is forced to handle each case
 * explicitly (see classifyOutcome below for the exhaustiveness contract).
 */
export type BranchOutcome =
  VerdictOutcome | NoVerdictOutcome | MechanicalFaultOutcome | PermissionDeniedOutcome | SkippedOutcome | ParkedOutcome;

export function makeVerdictOutcome(
  verdict: Verdict,
  authentication?: AuthenticationReadiness,
  observedIntervals?: readonly ObservedInterval[],
): VerdictOutcome {
  return {
    kind: 'verdict',
    verdict,
    ...(authentication ? { authentication } : {}),
    ...(observedIntervals ? { observedIntervals } : {}),
  };
}

export function makeNoVerdictOutcome(
  reason: string,
  authentication?: AuthenticationReadiness,
  observedIntervals?: readonly ObservedInterval[],
): NoVerdictOutcome {
  return {
    kind: 'no-verdict',
    reason,
    ...(authentication ? { authentication } : {}),
    ...(observedIntervals ? { observedIntervals } : {}),
  };
}

export function makeMechanicalFaultOutcome(
  reason: string,
  authentication?: AuthenticationReadiness,
  observedIntervals?: readonly ObservedInterval[],
  reviewHistory?: ReviewHistoryFault,
): MechanicalFaultOutcome {
  return {
    kind: 'mechanical-fault',
    reason,
    ...(reviewHistory ? { reviewHistory } : {}),
    ...(authentication ? { authentication } : {}),
    ...(observedIntervals ? { observedIntervals } : {}),
  };
}

export function makeSkippedOutcome(): SkippedOutcome {
  return { kind: 'skipped' };
}

export function makeParkedOutcome(attempt?: number): ParkedOutcome {
  return { kind: 'parked', ...(attempt === undefined ? {} : { attempt }) };
}

/** A single member of a concurrent group: its name, dispatched skill, and outcome. */
export interface GroupMember {
  name: string;
  skill: string;
  outcome: BranchOutcome;
}

/** The aggregate result of a concurrent group's branches, ready for join. */
export interface GroupResult {
  members: GroupMember[];
}

/**
 * This helper's `never` assignment inside the switch is what forces a
 * compile error if a new BranchOutcome variant is ever added without
 * updating this function — the domain-integrity requirement from
 * adr-2026-07-10-concurrent-group-core.md. There is deliberately NO
 * `default:` branch: a `default:` would silently swallow a missing variant
 * at runtime instead of failing the build.
 */
export function classifyOutcome(outcome: BranchOutcome): string {
  switch (outcome.kind) {
    case 'verdict':
      return `verdict:${outcome.verdict}`;
    case 'no-verdict':
      return 'no-verdict';
    case 'mechanical-fault':
      return 'mechanical-fault';
    case 'permission-denied':
      return 'permission-denied';
    case 'skipped':
      return 'skipped';
    case 'parked':
      return 'parked';
  }
  return assertNever(outcome);
}

function assertNever(x: never): never {
  throw new Error(`group-core: unhandled BranchOutcome kind: ${JSON.stringify(x)}`);
}

/** The `group_member_step` variant of `ConductorEvent` (Task 25). */
export type GroupMemberStepEvent = Extract<ConductorEvent, { type: 'group_member_step' }>;

/** The `parallel_started` variant of `ConductorEvent`. */
export type ParallelStartedEvent = Extract<ConductorEvent, { type: 'parallel_started' }>;

/** The `parallel_failure` variant of `ConductorEvent`. */
export type ParallelFailureEvent = Extract<ConductorEvent, { type: 'parallel_failure' }>;

/**
 * Builds the `parallel_started` event payload from a group's FULL member
 * list (including any `SkippedOutcome` phantom members that were never
 * dispatched). Only members that were actually dispatched — i.e. every
 * outcome kind OTHER than `skipped` — appear in `branches`, so a phantom
 * member (skipped by tier/track/feature-type/skipWhenSkipped) never shows
 * up in the event stream as if it had run (adr-2026-07-10-validation-group-
 * join.md; Task 15 membership resolution). Callers that already filter to a
 * dispatchable-only list before calling this (e.g. conductor.ts's built-in
 * group join) get an identical result either way, since skipped members are
 * filtered here regardless.
 */
export function buildParallelStartedEvent(step: StepName, members: GroupMember[]): ParallelStartedEvent {
  return {
    type: 'parallel_started',
    step,
    branches: members.filter((m) => m.outcome.kind !== 'skipped').map((m) => m.name),
  };
}

/**
 * Builds one `parallel_failure` event per member whose outcome is NOT a
 * passing verdict — `no-verdict` (infra/dispatch failure) or `verdict:fail`/
 * `verdict:blocked` (a real, content-level validator failure) — each event
 * naming that specific member (`branch`), so a mixed-outcome join (some
 * members pass, one or more fail) attributes the failure to the RIGHT
 * validator instead of a single ambiguous group-level failure. Skipped and
 * parked members never produce a `parallel_failure` — they were never
 * dispatched or intentionally stopped.
 */
export function buildParallelFailureEvents(step: StepName, members: GroupMember[]): ParallelFailureEvent[] {
  const events: ParallelFailureEvent[] = [];
  for (const member of members) {
    const { outcome } = member;
    if (outcome.kind === 'skipped' || outcome.kind === 'parked') continue;
    if (outcome.kind === 'verdict' && outcome.verdict === 'pass') continue;

    const error =
      outcome.kind === 'no-verdict' || outcome.kind === 'mechanical-fault'
        ? outcome.reason
        : `branch ${member.name} failed: ${classifyOutcome(outcome)}`;
    events.push({ type: 'parallel_failure', step, branch: member.name, error });
  }
  return events;
}

/**
 * Runs a set of async thunks with concurrency capped at `limit` (a small
 * promise-based semaphore, no external deps). Results are returned in the
 * same order as the input thunks, regardless of completion order. A cap of
 * 1 yields strictly sequential execution — the mechanism validation-group
 * fan-out relies on for `validation_concurrency: 1`.
 *
 * If any thunk rejects, the returned promise rejects with that error (the
 * first rejection observed); other in-flight thunks are not cancelled, but
 * no further thunks past those already started/queued are newly launched
 * once rejection has been recorded for the caller's promise chain.
 */
/**
 * Runs `thunks` with concurrency capped at `limit`. When `signal` is
 * provided and aborts mid-run, no NEW thunks are launched, but thunks
 * already in flight are allowed to settle on their own (they are expected
 * to observe the same signal internally — e.g. `runGroupBranch` — and
 * unwind quickly). Once all in-flight thunks have settled after an abort,
 * the promise RESOLVES (never rejects) with only the outcomes that
 * actually completed, in original input order — completed work is never
 * thrown away, letting the caller persist synthetic keys for whatever
 * finished before the abort. Branches that never started, or were
 * in-flight but didn't complete before abort, are simply absent from the
 * result array (there is no outcome to report for them).
 */
export function runWithConcurrency<T>(
  thunks: Array<() => Promise<T>>,
  limit: number,
  signal?: AbortSignal,
): Promise<T[]> {
  if (limit < 1) {
    throw new Error(`group-core: runWithConcurrency limit must be >= 1, got ${limit}`);
  }

  return new Promise<T[]>((resolve, reject) => {
    const results: Array<T | undefined> = new Array(thunks.length);
    let nextIndex = 0;
    let inFlight = 0;
    let completed = 0;
    let settled = false;
    let aborted = signal?.aborted ?? false;

    const finishOnAbort = () => {
      if (settled || !aborted || inFlight > 0) return;
      settled = true;
      resolve(results.filter((v): v is T => v !== undefined));
    };

    if (thunks.length === 0) {
      resolve([]);
      return;
    }

    if (signal && !aborted) {
      signal.addEventListener(
        'abort',
        () => {
          aborted = true;
          finishOnAbort();
        },
        { once: true },
      );
    }

    const launchNext = () => {
      if (settled) return;
      if (aborted) return;
      if (nextIndex >= thunks.length) return;

      const index = nextIndex;
      nextIndex += 1;
      inFlight += 1;

      thunks[index]!()
        .then((value) => {
          results[index] = value;
          completed += 1;
          inFlight -= 1;
          if (aborted) {
            finishOnAbort();
            return;
          }
          if (completed === thunks.length) {
            settled = true;
            resolve(results.filter((v): v is T => v !== undefined));
            return;
          }
          launchNext();
        })
        .catch((err) => {
          inFlight -= 1;
          if (aborted) {
            finishOnAbort();
            return;
          }
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
    };

    for (let i = 0; i < limit && i < thunks.length; i += 1) {
      launchNext();
    }

    // Signal was already aborted before any thunk had a chance to launch.
    finishOnAbort();
  });
}

/**
 * The narrow slice of `StepRunner` the branch executor needs — dependency
 * injected so group-core has no runtime import of the concrete
 * DefaultStepRunner (mirrors the mock-StepRunner seam used throughout
 * conductor.test.ts).
 */
export interface BranchStepRunner {
  run(step: StepName, state: ConductState, opts?: StepRunOptions): Promise<StepRunResult>;
  escalateForStep?(step: StepName, state: ConductState): boolean;
  beginProviderBranch?(step: StepName): ProviderSessionScope | undefined;
  resetSession?(step?: StepName, providerKey?: string): Promise<void>;
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The narrow slice of `RateLimitEpisode` the branch executor needs — passed
 * in (dependency-injected) rather than owned by the branch, so multiple
 * concurrent branches hitting rate limits share ONE episode instance, with
 * the later deadline winning (episode extension). Mirrors the semantics of
 * the SERIAL loop's rate-limit handling in conductor.ts:1717-1755.
 */
export interface BranchRateLimitEpisode {
  enter(untilMs: number): void;
  clear(signal?: AbortSignal): Promise<void>;
}

/** Common attribution retained on every observation for one admitted branch. */
export interface GroupBranchLifecycleBase {
  member: string;
  skill: string;
  executionContext?: ExecutionContext;
}

/** One logical branch has passed the group semaphore and may now perform work. */
export interface GroupBranchAdmission extends GroupBranchLifecycleBase {}

/** One actual `StepRunner.run` invocation and its complete returned facts. */
export interface GroupBranchAttempt extends GroupBranchLifecycleBase {
  /** The branch policy attempt number supplied to this invocation. */
  attempt: number;
  /** Present when the runner returned normally; preserves provider/usage facts verbatim. */
  result?: StepRunResult;
  /** Present when the runner threw before producing a typed result. */
  error?: string;
}

/** A normal retry advances the branch's finite policy attempt budget. */
export interface GroupBranchRetry extends GroupBranchLifecycleBase {
  /** The policy attempt about to run, after a prior retryable failure. */
  attempt: number;
}

/** One rate-limit wait observed before the branch is eligible to dispatch again. */
export interface GroupBranchRateLimitWait extends GroupBranchLifecycleBase {
  /** Rounded-up duration until the episode's bounded deadline. */
  waitSeconds: number;
  /** The bounded epoch-millisecond deadline given to the shared episode. */
  deadline: number;
  /** Closed reason retained on the existing rate-limit event schema. */
  reason?: 'usage-exhausted';
  /** Provider identity only when the runner supplied a non-empty value. */
  provider?: string;
}

/** One admitted branch has returned its final outcome, before caller join work. */
export interface GroupBranchSettlement extends GroupBranchLifecycleBase {
  outcome: BranchOutcome;
  /** Every actual runner invocation, including rate-limit and fallback facts. */
  attempts: readonly GroupBranchAttempt[];
  /** Retained independently so a consumer need not reinterpret the branch outcome. */
  observedIntervals?: readonly ObservedInterval[];
}

/**
 * Shared lifecycle observer for group branches. Group core only reports these
 * facts; the caller-owned lifecycle scope remains responsible for event
 * delivery, timing, and terminal classification.
 */
export interface GroupBranchLifecycleObserver {
  onAdmitted(observation: GroupBranchAdmission): void | Promise<void>;
  onAttempt(observation: GroupBranchAttempt): void | Promise<void>;
  onRetry(observation: GroupBranchRetry): void | Promise<void>;
  onRateLimitWait?(observation: GroupBranchRateLimitWait): void | Promise<void>;
  onSettled(observation: GroupBranchSettlement): void | Promise<void>;
}

export interface BranchExecutorDeps {
  stepRunner: BranchStepRunner;
  /**
   * Optional post-success verification for a branch dispatch. Returning a
   * reason, or throwing, makes the otherwise successful attempt retryable
   * and consumes the branch's ordinary retry budget.
   */
  verifyDispatch?: (result: StepRunResult, attempt: number) => Promise<string | undefined>;
  /** Daemon-scoped admission state shared by every concurrent member. */
  providerAvailability?: ProviderAvailability;
  /** Daemon-origin durable projection of a newly opened suppression window. */
  onProviderSuppressed?: (provider: string, deadline: number) => void | Promise<void>;
  /** Engine-rendered PRD widening history for the prd_audit member only. */
  prdWideningReviewContext?: StepRunOptions['prdWideningReviewContext'];
  /** Every production branch reports its admitted lifecycle through this observer. */
  lifecycleObserver: GroupBranchLifecycleObserver;
  /** Test seam: override session-id minting instead of importing uuid. */
  mintSessionId?: () => string;
  /**
   * Shared rate-limit episode coordinator (Task 6). When a branch's step
   * result is `rateLimited`, the branch calls `enter(deadline)` on this
   * shared episode and awaits `clear()` before retrying — WITHOUT burning
   * the branch's own retry budget, mirroring conductor.ts's SERIAL loop.
   * Optional: when absent, the branch waits out its own deadline through
   * `rateLimitSleep` (still without burning budget).
   */
  rateLimitEpisode?: BranchRateLimitEpisode;
  /**
   * The wait taken when no shared episode coordinates the backoff. Defaults
   * to a real timer that the branch `signal` cuts short.
   */
  rateLimitSleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * Task 8: abort signal threaded through the branch's rate-limit episode
   * wait (`rateLimitEpisode.clear(signal)`) and checked before every
   * dispatch. When aborted, the branch exits cleanly — no unhandled
   * rejection, no further `stepRunner.run` calls — and returns a
   * `no-verdict` outcome with reason "aborted" so the caller still has a
   * recorded outcome to persist a synthetic key for.
   */
  signal?: AbortSignal;
  /** Daemon-only admission check for a member's next provider attempt. */
  operatorParkBoundary?: () => Promise<boolean>;
  /**
   * Task 9: project root used to scope the stale-marker sweep
   * (`sweepStaleReviewArtifacts`) to THIS member's own step name before its
   * first dispatch. Optional: when absent, no sweep is performed (matches
   * the SERIAL loop's fail-open default for steps outside STALE_SWEEP_STEPS
   * / missing session timestamps).
   */
  projectRoot?: string;
  /**
   * Task 9: session start timestamp passed through to
   * `sweepStaleReviewArtifacts` — an artifact older than this predates the
   * current session and is swept; a fresher one (e.g. another member's
   * own in-session marker) is left untouched. Mirrors the SERIAL loop's
   * `state.session_started_at` (conductor.ts:1577-1590).
   */
  sessionStartedAt?: number;
  /**
   * Task 8 (gate-code-validity-on-redispatch, #817): resolved project config,
   * threaded through to `sweepStaleReviewArtifacts` so its `gate_code_validity`
   * kill-switch is honored on the parallel-branch sweep path — mirrors the
   * SERIAL loop's `this.config` pass-through (conductor.ts). Optional: when
   * absent, `sweepStaleReviewArtifacts` resolves the flag to its default (on).
   */
  config?: HarnessConfig;
  /**
   * Task 25: per-branch step-event attribution. Invoked once with
   * `phase: 'dispatch'` immediately before each `stepRunner.run` call, and
   * once with `phase: 'result'` (carrying the classified outcome) right
   * before `runGroupBranch` returns — always attributed to THIS member
   * (`member.name`/`member.skill`), never the group's own name, so an
   * observer watching the event stream can tell which validator branch a
   * given dispatch/outcome belongs to even when several members share a
   * concurrent join round. Optional: when absent, no event is emitted —
   * existing callers that don't pass it see no behavior change.
   */
  onMemberEvent?: (event: GroupMemberStepEvent) => void | Promise<void>;
  /**
   * Caller-owned execution identity. It is per invocation (never mutable
   * runner state), survives retries, and is forwarded to every runner attempt.
   */
  executionContext?: ExecutionContext;
  /**
   * adr-2026-08-25-engine-stamped-ship-tail-verdict-run-identity D1: this
   * branch dispatch's engine-owned run identity, threaded verbatim into
   * `stepRunner.run` so the branch's provider-lifecycle `attempt.id` is the
   * same value the join stamps into its verdict sidecar. Absent for callers
   * outside the identity seam.
   */
  runId?: string;
}

/**
 * Typed execution seam for a branch that belongs to a concurrent group but
 * is not a lifecycle step. The caller retains ownership of its string member
 * identity, policy, and domain outcome; this core deliberately never coerces
 * the member ID to `StepName` or writes it into `ConductState`.
 *
 * Auxiliary callers can compose this with `runWithConcurrency` and supply an
 * executor backed by the same provider/session and rate-limit primitives as
 * lifecycle branches, while preserving their own closed outcome union.
 */
export type AuxiliaryBranchExecutor<MemberId extends string, Policy, Outcome> = (
  memberId: MemberId,
  policy: Policy,
) => Promise<Outcome>;

/** A policy-bearing auxiliary member, deliberately separate from `GroupMember`. */
export interface AuxiliaryGroupMember<MemberId extends string, Policy> {
  memberId: MemberId;
  policy: Policy;
}

/**
 * Runs one typed auxiliary branch without inventing a lifecycle-step identity
 * or mutable conductor state for it.
 */
export async function runAuxiliaryGroupBranch<MemberId extends string, Policy, Outcome>(
  memberId: MemberId,
  policy: Policy,
  execute: AuxiliaryBranchExecutor<MemberId, Policy, Outcome>,
): Promise<Outcome> {
  return execute(memberId, policy);
}

/**
 * Schedules auxiliary branches through the shared capped semaphore. Each
 * branch receives its own resolved policy unchanged, leaving provider
 * fallback, retry, fresh-session, rate-limit, and actual-provider outcome
 * attribution to the injected provider-aware executor rather than inventing
 * a lifecycle `StepName` for the auxiliary member.
 */
export function runAuxiliaryGroupBranches<MemberId extends string, Policy, Outcome>(
  members: readonly AuxiliaryGroupMember<MemberId, Policy>[],
  maxParallel: number,
  execute: AuxiliaryBranchExecutor<MemberId, Policy, Outcome>,
): Promise<Outcome[]> {
  return runWithConcurrency(
    members.map(
      ({ memberId, policy }) =>
        () =>
          runAuxiliaryGroupBranch(memberId, policy, execute),
    ),
    maxParallel,
  );
}

/**
 * Runs a single concurrent-group branch to completion: creates one detached
 * provider-session scope when the runner supports provider routing, otherwise
 * mints the legacy scalar session id. Neither path uses the shared
 * main-conductor session (adr-2026-07-10-concurrent-group-core.md). Dispatches
 * the member's OWN step/skill name (not the group name — the bug the ADR calls
 * out), and retries up to `maxRetries` times with a fresh session identity for
 * every dispatch.
 *
 * Returns a `BranchOutcome`: `verdict:pass` on the first successful
 * dispatch, or `no-verdict` (carrying the last failure's output) once
 * `maxRetries` is exhausted without success. Rate-limit/authFailure
 * handling and verdict parsing beyond pass/fail are out of scope for this
 * task (Tasks 6-7).
 */
export async function runGroupBranch(
  member: GroupMember,
  state: ConductState,
  deps: BranchExecutorDeps,
  maxRetries: number,
): Promise<BranchOutcome> {
  if (deps.lifecycleObserver === undefined) {
    throw new Error('runGroupBranch requires a lifecycleObserver');
  }
  // `runWithConcurrency` calls this only after semaphore admission. If an
  // abort won the race before that call, there was no work admission and no
  // lifecycle start, settlement, or duration to report.
  if (deps.signal?.aborted) return makeNoVerdictOutcome('aborted');

  const observer = deps.lifecycleObserver;
  const lifecycleAttempts: GroupBranchAttempt[] = [];
  let admitted = false;
  // Admission registers the execution scope synchronously, but its event
  // subscribers (persistence/export) must not serialize sibling dispatch.
  // Await the delivery at settlement so the lifecycle stream remains ordered
  // before this branch can report its result.
  let admissionDelivery: Promise<void> = Promise.resolve();
  const lifecycleDeps: BranchExecutorDeps = {
    ...deps,
    lifecycleObserver: {
      onAdmitted: (observation) => {
        admitted = true;
        admissionDelivery = Promise.resolve(observer.onAdmitted(observation));
        return Promise.resolve();
      },
      onAttempt: async (observation) => {
        lifecycleAttempts.push(observation);
        await observer.onAttempt(observation);
      },
      onRetry: (observation) => observer.onRetry(observation),
      onRateLimitWait: (observation) => observer.onRateLimitWait?.(observation),
      // The outer exit point below is the sole settlement owner.
      onSettled: () => undefined,
    },
  };
  const outcome = await runGroupBranchInner(member, state, lifecycleDeps, maxRetries);
  if (admitted) {
    await admissionDelivery;
    await observer.onSettled({
      member: member.name,
      skill: member.skill,
      ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
      outcome,
      attempts: lifecycleAttempts,
      ...(!('observedIntervals' in outcome) || outcome.observedIntervals === undefined
        ? {}
        : { observedIntervals: outcome.observedIntervals }),
    });
  }
  // Task 25: emit the member-attributed result event AFTER the outcome is
  // known, regardless of which of the inner function's several return
  // points produced it — a single exit point for event emission so every
  // outcome (pass, no-verdict/aborted/authFailure, retries exhausted) is
  // reported exactly once, attributed to THIS member.
  await deps.onMemberEvent?.({
    type: 'group_member_step',
    member: member.name,
    skill: member.skill,
    phase: 'result',
    outcome: classifyOutcome(outcome),
    ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
  });
  return outcome;
}

async function runGroupBranchInner(
  member: GroupMember,
  state: ConductState,
  deps: BranchExecutorDeps,
  maxRetries: number,
): Promise<BranchOutcome> {
  const mintSessionId = deps.mintSessionId ?? uuidv4;
  const memberStep = member.name as StepName;
  const providerSessions = deps.stepRunner.beginProviderBranch?.(memberStep);
  // A provider branch is born as its own fresh, detached scope. Legacy
  // scalar branches need the serial lifecycle reset instead; applying it to
  // provider branches would mutate the shared serial-session authority.
  if (!providerSessions) await deps.stepRunner.resetSession?.(memberStep);
  const escalate = deps.stepRunner.escalateForStep?.(memberStep, state) ?? true;

  // Task 9: sweep THIS member's own stale marker (if any) before its first
  // dispatch — scoped to member.name so branch A's leftover marker can
  // never touch branch B's. No-op when projectRoot is not provided, or when
  // the member's step is outside STALE_SWEEP_STEPS / the artifact is fresh
  // (see sweepStaleReviewArtifacts, artifacts.ts).
  if (deps.projectRoot !== undefined) {
    await sweepStaleReviewArtifacts(deps.projectRoot, member.name as StepName, deps.sessionStartedAt, deps.config);
  }

  let lastOutput = '';
  const observedIntervals: ObservedInterval[] = [];
  const rateLimitWaitBound = createRateLimitWaitBound();
  // Initial fan-out is admitted by the group entry gate.  From the first
  // provider call onward, every loop iteration is a possible redispatch,
  // including free retries that reset `attempt` back to one.
  let dispatchedOnce = false;
  const accumulatedObservedIntervals = () => (observedIntervals.length > 0 ? observedIntervals : undefined);
  const declineRedispatchAtBoundary = async (attempt: number): Promise<BranchOutcome | undefined> => {
    if (dispatchedOnce && (await deps.operatorParkBoundary?.().catch(() => true))) {
      return makeParkedOutcome(attempt);
    }
    return undefined;
  };

  // Pre-dispatch setup above can yield. Abort once more before admitting the
  // logical execution so queue/pre-admission cancellation never manufactures
  // a lifecycle start or duration.
  if (deps.signal?.aborted) return makeNoVerdictOutcome('aborted');
  await deps.lifecycleObserver.onAdmitted({
    member: member.name,
    skill: member.skill,
    ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
  });
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    // Task 8: check before every dispatch — an abort observed while queued
    // behind the semaphore, or between retries, must stop the branch from
    // issuing another stepRunner.run() call.
    if (deps.signal?.aborted) {
      return makeNoVerdictOutcome('aborted', undefined, accumulatedObservedIntervals());
    }
    // The group entry gate covers initial fan-out. Re-read park state before
    // each member attempt so a member already running can drain, while a
    // retry after the park is declined without becoming a branch failure.
    const parkedBeforeDispatch = await declineRedispatchAtBoundary(attempt);
    if (parkedBeforeDispatch) return parkedBeforeDispatch;

    await deps.onMemberEvent?.({
      type: 'group_member_step',
      member: member.name,
      skill: member.skill,
      phase: 'dispatch',
      ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
    });
    let result: StepRunResult;
    try {
      dispatchedOnce = true;
      result = await deps.stepRunner.run(
        memberStep,
        state,
        providerSessions
          ? {
              providerSessions,
              attempt,
              escalate,
              runId: deps.runId,
              executionContext: deps.executionContext,
              ...(member.skill ? { branchSkill: member.skill } : {}),
              ...(member.name === 'prd_audit' && deps.prdWideningReviewContext
                ? { prdWideningReviewContext: deps.prdWideningReviewContext }
                : {}),
            }
          : {
              sessionId: mintSessionId(),
              resume: false,
              attempt,
              escalate,
              runId: deps.runId,
              executionContext: deps.executionContext,
              ...(member.skill ? { branchSkill: member.skill } : {}),
              ...(member.name === 'prd_audit' && deps.prdWideningReviewContext
                ? { prdWideningReviewContext: deps.prdWideningReviewContext }
                : {}),
            },
      );
    } catch (err) {
      // A THROW from the step runner is an infra failure of THIS branch
      // only — classified exactly like a `success: false` attempt (burns a
      // retry, ultimately a no-verdict outcome), never a rejection that
      // would tear down `runWithConcurrency` and cancel/starve sibling
      // branches (acceptance flow B: a crashing validator must not stop
      // its siblings from dispatching).
      lastOutput = err instanceof Error ? err.message : String(err);
      rateLimitWaitBound.recordNonRateLimited();
      await deps.lifecycleObserver.onAttempt({
        member: member.name,
        skill: member.skill,
        ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
        attempt,
        error: lastOutput,
      });
      if (attempt < maxRetries) {
        const parkedBeforeRetry = await declineRedispatchAtBoundary(attempt + 1);
        if (parkedBeforeRetry) return parkedBeforeRetry;
        await deps.lifecycleObserver.onRetry({
          member: member.name,
          skill: member.skill,
          ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
          attempt: attempt + 1,
        });
      }
      continue;
    }
    await deps.lifecycleObserver.onAttempt({
      member: member.name,
      skill: member.skill,
      ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
      attempt,
      result,
    });
    if (result.observedIntervals) {
      observedIntervals.push(...result.observedIntervals);
    }
    if (!result.rateLimited) {
      rateLimitWaitBound.recordNonRateLimited();
    }

    // Projection and capability faults are deterministic engine preconditions,
    // not provider failures. Surface them to the group join without consuming
    // its ordinary retry budget so auto/daemon matches the serial path.
    const deterministicFault =
      member.name === 'architecture_review_as_built'
        ? result.asBuiltFault
        : member.name === 'prd_audit'
          ? result.prdAuditFault
          : undefined;
    if (deterministicFault) {
      return makeMechanicalFaultOutcome(
        deterministicFault.reason,
        result.authentication,
        accumulatedObservedIntervals(),
        deterministicFault.kind === 'review-history' ? deterministicFault.reviewHistory : undefined,
      );
    }

    if (result.success) {
      let verificationFailure: string | undefined;
      try {
        verificationFailure = await deps.verifyDispatch?.(result, attempt);
      } catch (err) {
        verificationFailure = err instanceof Error ? err.message : String(err);
      }
      if (verificationFailure !== undefined) {
        lastOutput = verificationFailure;
        if (attempt < maxRetries) {
          const parkedBeforeRetry = await declineRedispatchAtBoundary(attempt + 1);
          if (parkedBeforeRetry) return parkedBeforeRetry;
          await deps.lifecycleObserver.onRetry({
            member: member.name,
            skill: member.skill,
            ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
            attempt: attempt + 1,
          });
        }
        continue;
      }
      return makeVerdictOutcome('pass', result.authentication, accumulatedObservedIntervals());
    }

    // Rate limit: enter the shared episode with the parsed deadline (or a
    // default backoff window), await clear(), then retry WITHOUT burning
    // the branch's retry budget — mirrors conductor.ts:1717-1755.
    if (result.rateLimited) {
      const waitKind = result.deadline === undefined ? 'undated' : 'dated';
      const waitDecision = rateLimitWaitBound.recordRateLimited(waitKind);
      if (!waitDecision.allowed) {
        return makeNoVerdictOutcome(
          `rate-limit waits exhausted: classified as rate-limited after ${waitDecision.count} consecutive waits ${waitDecision.kind === 'dated' ? 'with' : 'without'} a reset time`,
          result.authentication,
          accumulatedObservedIntervals(),
        );
      }
      const observation = observeRateLimitWait(result, Date.now());
      await deps.lifecycleObserver.onRateLimitWait?.({
        member: member.name,
        skill: member.skill,
        ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
        ...observation,
      });
      if (observation.reason === 'usage-exhausted' && observation.provider !== undefined) {
        deps.providerAvailability?.suppress(observation.provider, observation.deadline);
        await deps.onProviderSuppressed?.(observation.provider, observation.deadline);
      }

      const remainingMs = observation.deadline - Date.now();
      if (deps.rateLimitEpisode) {
        // The episode reads an expired deadline as a request to clear, which
        // would release every other member's backoff. Only a live deadline
        // may extend the shared episode; this branch still waits on it.
        if (remainingMs > 0) deps.rateLimitEpisode.enter(observation.deadline);
        await deps.rateLimitEpisode.clear(deps.signal);
      } else if (remainingMs > 0) {
        await (deps.rateLimitSleep ?? abortableSleep)(remainingMs, deps.signal);
      }

      // The episode wait may have resolved BECAUSE the signal aborted
      // (not because the rate limit actually cleared) — exit cleanly with
      // a recorded outcome instead of looping back into another dispatch.
      if (deps.signal?.aborted) {
        return makeNoVerdictOutcome('aborted', undefined, accumulatedObservedIntervals());
      }

      attempt -= 1;
      continue;
    }

    // Auth failure: does NOT burn the retry budget (matches the SERIAL
    // loop's park-then-resume semantics, conductor.ts:1771-1775), but this
    // task does not implement park/resume itself — that belongs to the
    // group CORE/join logic (Tasks 17+). Surface immediately as a
    // no-verdict outcome carrying the "authFailure" reason so the core can
    // route it to halt/park handling instead of silently retrying it.
    if (result.authFailure) {
      return makeNoVerdictOutcome('authFailure', result.authentication, accumulatedObservedIntervals());
    }

    if (result.permissionDenied) {
      return {
        kind: 'permission-denied',
        provider: result.actualProvider ?? result.preferredProvider ?? 'selected provider',
        reason: result.output ?? 'Permission review denied the required action.',
        ...(result.authentication
          ? {
              authentication: {
                provider: result.authentication.provider,
                source: result.authentication.source,
                state: result.authentication.state,
              },
            }
          : {}),
        ...(accumulatedObservedIntervals() ? { observedIntervals: accumulatedObservedIntervals() } : {}),
      };
    }

    lastOutput = result.output ?? lastOutput;
    // Only the ordinary failure path advances the finite policy budget. A
    // rate-limit episode and session recovery both continue above with the
    // same attempt number, so neither becomes a policy-retry observation.
    if (attempt < maxRetries) {
      const parkedBeforeRetry = await declineRedispatchAtBoundary(attempt + 1);
      if (parkedBeforeRetry) return parkedBeforeRetry;
      await deps.lifecycleObserver.onRetry({
        member: member.name,
        skill: member.skill,
        ...(deps.executionContext === undefined ? {} : { executionContext: deps.executionContext }),
        attempt: attempt + 1,
      });
    }
  }

  return makeNoVerdictOutcome(lastOutput || 'retries exhausted', undefined, accumulatedObservedIntervals());
}
