# Implementation Plan: Explain malformed recovery budget requests (#3315)

**Date:** 2026-12-13
**Design:** .docs/specs/2026-12-13-kickback-budget-inspect-gate-fails-as-unknown-comm.md
**Stories:** .docs/stories/kickback-budget-inspect-gate-fails-as-unknown-comm.md
**Conflict check:** Small tier, no separate report required

## Summary

One task keeps invalid budget requests in their own CLI branch. It tells the operator which argument needs correction and preserves existing valid operations.

## Technical Approach

Verified on d19de3f416. The parser in `kickback-budget-command.ts` returns null for both unrelated commands and invalid budget arguments. The executable then reaches the bare-command fallback. Reproduced with the selector in #3315. `adr-2026-08-29-operator-authorized-kickback-budget-recovery` D3 as amended reserves gate selection for mutations. The existing CLI catalog advertises the selector without that qualification. Preserve the registered detector, its public one-argument result, and the dispatcher's authority and recovery checks. No unconfirmed assumptions.

## Prerequisites

Use the existing TypeScript CLI test harness. No external services or migration.

## Tasks

### Task 1: Explain invalid budget arguments before recovery dispatch
**Story:** Story 1 (S1.1 through S1.4)
**Type:** negative-path
**Dependencies:** none
**Files:** src/conductor/src/engine/kickback-budget-command.ts, src/conductor/src/index.ts, src/conductor/src/cli.ts, src/conductor/test/cli/kickback-budget.test.ts, README.md, docs/reference/cli.md

**Steps:**
1. Follow the existing pre-boot refusal test in the budget CLI suite. Use its isolated local feature fixture and source entry with the tsx loader for S1.1, S1.3 and representative S1.4 malformed adjustments. Assert exit, stderr, absence of both fallback messages, unchanged ledger and park state. Use a table at the detector for the rest of S1.4. Retain the existing S1.2 valid-argument, human and JSON inspection, interactive adjustment and non-TTY refusal tests. Demonstrate scoped RED on the rejected selector and unqualified help.
2. Keep the paired flag map in detectKickbackBudgetCommand. Add an optional diagnostic sink for invalid budget inputs while returning null as before. Unrelated commands return null silently. Stop at one concrete error. Identify missing or unexpected action, extra argument, unknown or repeated option, absent value, incompatible option or missing required option. Check option membership per action explicitly, since the current count test accepts a lone --by or --rationale on inspect. Preserve the existing --format support on valid actions, help precedence, accepted free-text rationales and argv ordering for flag pairs.
3. Use the existing feature and format checks, positive safe integer conversion for --by on raise, parseChildId for explicit children, KICKBACK_BUDGET_GATES for mutation targets, the restack child requirement and isAcceptableOperatorRationale for the bounded reason. Identify invalid values by option and expected constraint without echoing the rationale. Leave feature existence, child state, authority and live halt checks with the dispatcher.
4. In the registered pre-dispatch branch in index.ts, capture the diagnostic and return with stderr and exit 1 before budget dispatch or the bare fallback. Preserve successful dispatch objects and all unrelated fallthrough. Clarify --gate in createProgram help, explain the correction in README.md and docs/reference/cli.md, including the repeated or missing --child case in Per-child selection. Keep rewind behavior unchanged.
5. Verify scoped GREEN with the budget CLI and help/registry tests. Commit the correction with its tests and documentation.

**Done when:**
- [test] The CLI help router renders `kickback-budget --help` with exit zero and identifies `--gate` as available only for raise and reset.
- [test] Valid inspect, raise and reset inputs produce unchanged detector dispatch objects and reach the existing budget dispatcher. Inspection keeps its human and JSON views and both mutations retain their prior authorization, exit status and budget effects, including non-TTY refusal without a ledger change.
- [test] Through src/index.ts, `kickback-budget inspect --feature demo --gate prd_audit` exits 1 with stderr naming `--gate` as unsupported for inspect, without an unknown-command error or inline hint.
- [test] For a missing or unknown action, stray argument, unknown, repeated or incompatible flag, missing required option or value, or invalid feature, format, child, gate, increase or rationale, the detector reports the offending argument or missing input and explains why. The executable emits that explanation on stderr, exits 1 before dispatch, emits neither an unknown-command error nor an inline hint, and leaves budget and recovery state unchanged.
- README.md and the CLI reference describe how to inspect without a gate selector and the reference explains the budget command's repeated or missing child argument refusal.

## Integration Points

Task 1 owns the executable checks for help, refusal and unchanged valid routing. The parser table covers the input permutations without launching one process per case.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given an operator requesting `kickback-budget --help`, when help is shown, then it exits zero and identifies `--gate` as available only for raise and reset. | 1 | "identifies `--gate` as available only for raise and reset" | diff-local |
| Story 1 happy: Given valid inspect, raise and reset arguments, when the CLI handles them, then inspection keeps its human and JSON views and both mutations retain their prior authorization, exit status and budget effects. | 1 | "Inspection keeps its human and JSON views and both mutations retain their prior authorization, exit status and budget effects" | diff-local |
| Story 1 negative: Given `kickback-budget inspect --feature demo --gate prd_audit`, when the CLI runs, then it exits 1 with stderr naming `--gate` as unsupported for inspect, without an unknown-command error or inline hint. | 1 | "exits 1 with stderr naming `--gate` as unsupported for inspect" | diff-local |
| Story 1 negative: Given a missing or unknown action, stray argument, unknown, repeated or incompatible flag, missing required option or value, or invalid feature, format, child, gate, increase or rationale, when the operator invokes `kickback-budget`, then the CLI exits nonzero, identifies an offending argument or missing input and explains why on stderr, emits neither an unknown-command error nor an inline hint, and leaves budget and recovery state unchanged. | 1 | "the detector reports the offending argument or missing input and explains why" | diff-local |

## Verification

Every happy and negative criterion maps to Task 1. No new ADR, task dependency or waiver.
