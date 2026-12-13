# ADR: Explicit policy as delegated over-scope authority

**Date:** 2026-12-13
**Status:** APPROVED
**Deciders:** Operator approval for #2204 on 2026-12-13

## Context

The August decision block requires human authorship. The September reconciliation decision separates case identity from authority. The October rework decision relies on an existing refusal. A new source of durable authority needs a narrow exception to human authorship while keeping provider output outside the decision store.

## Options Considered

- Require a separate structured grant for every decision. This simplifies verification but leaves the motivating written grant unresolved.
- Treat any baseline value as a ceiling. This mistakes a default for an operator decision.
- Require explicit evidence independent of the change. This resolves written grants when their terms are verifiable and keeps uncertain cases with the operator.

## Decision

### D1 — Establish authority independently

Use approved plan requirements from independently verified accepted content and explicit operator grants from the trusted target history preceding the change. Tie evidence to an immutable revision, exact passage, subject, scope and validity conditions. A seal verifies content integrity only. A commit, a default value, a comment claiming authorship or the candidate branch alone cannot prove authorization. Require evidence of operator approval covering the rule. Verify continued validity against intervening changes and expiry conditions before applying it. If the target, approval, current validity or applicability cannot be established, retain human review. Never import a later branch-authored exception as permission.

For #2204, a verified operator-approved temporary limit of 10 still in force and a proposed value of 20 on the same setting imply refusal. A temporary grant conditional on two unfinished features requires proof the expiration condition has not occurred. Reading 10 from configuration alone is insufficient.

### D2 — Separate applicability from disposition

Preserve existing human decisions and fresh same-case reconciliation first. Only evaluate remaining undecided findings with complete, valid evidence. The engine enumerates explicit rules and their direction. Compare typed limits and units mechanically. A bounded structured judgment may link a finding to a supplied explicit clause, identify covered behavior and explain applicability or uncertainty. It cannot supply a rule, authority, operator, accept/refuse verdict or override. Require complete source coverage, valid references and consistent constraints. A direct prohibition or exceeded ceiling suffices for refusal. Acceptance requires affirmative permission covering the entire finding. Conflict, partial permission, uncertainty or invalid output leaves the affected decision pending. Preserve independent valid siblings and existing higher-priority blockers.

### D3 — Extend decision authority without impersonation

Extend the existing feature decision store with a distinct policy origin, evidence revision and passage, verified scope, source identity, rationale and engine attribution. Preserve existing human rows and legacy imports without inventing policy evidence. Validate the extended representation on every read and write. Preserve source and case before decision, decision before effective binding. Never hold the store lease across model work. Recheck report, code, authority, case and decision revisions at commit and before reuse. Reject stale work. Scope automated decisions to the actual finding even under an unchanged story criterion. Changed or expired authority invalidates automatic reuse without erasing history. Deduplicate retries, allow explicit operator revision of either outcome and never supersede a human decision automatically. Failed writes or projection block routing.

### D4 — Keep one routing path and one event stream

Apply D1–D3 at shared PRD audit routing after prior decisions are reconciled and before the pending halt is finalized. Refresh classification after a write. Outstanding choices still halt. Preserve existing refusal evidence, rework eligibility and budgets. Extend the existing event union for evaluated, unresolved and recorded outcomes with stable finding identity and origin. Count distinct findings independently of repeated stops. Keep evidence in decision state and exclude raw policy text from telemetry.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | An independently approved written grant may govern without separate structured registration when its scope and continued validity are proven. | inferred | 85% | yes | Determines whether the reported temporary grant can qualify. | APPROVED by operator 2026-12-13 |

## Consequences

Written rules remain usable without delegating authority to a provider. Evidence checks may still leave historical grants unresolved. The store must distinguish historical manual decisions from conditional policy decisions on every projection and retry.
