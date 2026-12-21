import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

// ─────────────────────────────────────────────────────────────────────────────
// Task 16 — Boundary assertion: confine lock primitive behind one module.
//
// FR-20 caveat (ADR-010): the single-winner model is explicitly expected to
// change in a future iteration. It must therefore be isolated behind a single
// swappable boundary so routing, authoring, and the daemon loop call ONLY the
// exported API — never raw O_EXCL / daemon.pid references.
//
// These tests walk the source tree and assert:
//   1. ONLY `daemon-lock.ts` references `daemon.pid` or `O_EXCL` (the 'wx'
//      open flag used for O_EXCL in Node's fs.open / fs.promises.open API).
//   2. The module exports the canonical set of symbols callers are allowed to
//      use: acquire, isLive, reclaim, ensureRunning.
// ─────────────────────────────────────────────────────────────────────────────

const SRC_ROOT = resolve(import.meta.dirname, '../../src');
const DAEMON_LOCK_REL = 'engine/daemon-lock.ts';
const DAEMON_LOCK_ABS = resolve(SRC_ROOT, DAEMON_LOCK_REL);

/** Collect all .ts source files under a directory (recursively). */
function collectTs(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectTs(full));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      results.push(full);
    }
  }
  return results;
}

describe('daemon-lock boundary: confine lock primitive (FR-20, C3)', () => {
  it('only daemon-lock.ts references "daemon.pid" — no other source file encodes the pidfile path', () => {
    const allTs = collectTs(SRC_ROOT);
    const violators: string[] = [];

    for (const file of allTs) {
      if (file === DAEMON_LOCK_ABS) continue; // the boundary itself is exempt
      const content = readFileSync(file, 'utf8');
      if (content.includes('daemon.pid')) {
        violators.push(file.replace(SRC_ROOT + '/', ''));
      }
    }

    expect(violators, `Files outside daemon-lock.ts that reference "daemon.pid": ${violators.join(', ')}`).toHaveLength(
      0,
    );
  });

  it("only daemon-lock.ts uses O_EXCL open flag ('wx') — no other source file bypasses the boundary", () => {
    const allTs = collectTs(SRC_ROOT);
    const violators: string[] = [];

    // engine/park-marker.ts is an explicit, documented exemption: it uses
    // O_EXCL for its own idempotent `.daemon/parked/<slug>` marker create
    // (operator-park, FR-3) — an unrelated concern from the daemon pidfile/
    // lock boundary this test guards. It never references `daemon.pid` and
    // does not bypass daemon-lock's single-winner semantics.
    const EXEMPT_REL = [
      'engine/park-marker.ts',
      // The content-addressed suite gate owns a separate process-coordination
      // lock; it does not participate in daemon single-winner semantics.
      'engine/full-suite-fingerprint.ts',
      'engine/full-suite-verifier.ts',
      // The protected-artifact seal uses create-once publication for an
      // immutable baseline; it is unrelated to daemon process ownership.
      'engine/protected-artifact-seal.ts',
      // The rebase-repair ledger serializes durable `.pipeline` updates. It
      // neither references `daemon.pid` nor participates in daemon ownership.
      'engine/test-suite-remediation.ts',
      // Conduct-state leasing protects one state file, not daemon process
      // ownership; its separate owner record deliberately uses O_EXCL.
      'engine/conduct-state-lease.ts',
      // Feature dispatch leasing serializes a single feature's daemon and
      // operator work. Its exclusive owner publication and stale-recovery
      // claim do not use the global daemon pidfile or its ownership boundary.
      'engine/feature-dispatch-lease.ts',
      // Rebase-recovery clearing uses a create-once generation claim to bind
      // the claimed HALT body to its sidecar provenance. It is neither a
      // daemon process owner nor a participant in daemon.pid arbitration.
      'engine/halt-marker.ts',
      // Atomic state replacement creates a unique same-directory temporary
      // file before rename; it is unrelated to the daemon pidfile.
      'engine/filesystem-conduct-state-store.ts',
      // Engine repair state uses the same unique temporary-file publication
      // pattern; it does not participate in daemon process ownership.
      'engine/engine-state-store.ts',
      // Rejected review response records are immutable per-attempt evidence.
      // Exclusive creation prevents a concurrent replay from overwriting a
      // retained response; it neither references daemon.pid nor participates
      // in daemon process ownership.
      'engine/build-review-rejection-retention.ts',
      // OTel spool files use exclusive creation only to publish immutable
      // batches and elect their independent drainer lease. Neither path
      // participates in daemon process ownership or references daemon.pid.
      'engine/otel/spool-lease.ts',
      'engine/otel/spool-store.ts',
      // BUILD command ownership is a worktree-local write guard, independent
      // of the daemon's single-process ownership boundary.
      'engine/build-command-guard.ts',
    ];

    for (const file of allTs) {
      if (file === DAEMON_LOCK_ABS) continue;
      const rel = file.replace(SRC_ROOT + '/', '');
      if (EXEMPT_REL.includes(rel)) continue;
      const content = readFileSync(file, 'utf8');
      // 'wx' is the Node fs open flag for O_EXCL (create, fail-if-exists).
      if (content.includes("'wx'") || content.includes('"wx"')) {
        violators.push(rel);
      }
    }

    expect(
      violators,
      `Files outside daemon-lock.ts that use the O_EXCL 'wx' open flag: ${violators.join(', ')}`,
    ).toHaveLength(0);
  });

  it('daemon-lock.ts exports the canonical boundary API: acquire, isLive, reclaim, ensureRunning', async () => {
    // Dynamic import so this test fails with a clear message if the module is absent.
    const mod = (await import('../../src/engine/daemon-lock.js')) as Record<string, unknown>;

    const required = ['acquire', 'isLive', 'reclaim', 'ensureRunning'] as const;
    for (const name of required) {
      expect(typeof mod[name], `Expected export "${name}" to be a function`).toBe('function');
    }
  });

  it('the boundary module is the single source of truth (only daemon-lock.ts imports fs.open / fs.promises.open for pidfile creation)', () => {
    // Sanity check: daemon-lock.ts itself uses the lock primitives.
    const lockSrc = readFileSync(DAEMON_LOCK_ABS, 'utf8');
    // The module uses 'wx' flag for O_EXCL.
    expect(lockSrc).toContain("'wx'");
    // The module encodes the pidfile name.
    expect(lockSrc).toContain('daemon.pid');
  });
});
