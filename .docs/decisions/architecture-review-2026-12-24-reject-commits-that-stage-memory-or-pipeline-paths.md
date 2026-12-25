# Architecture Review: Prevent runtime state in Git commits

**Date:** 2026-12-24
**Inputs reviewed:** #3708 product requirements FR-1 through FR-6, checkout component and sequence diagrams, registry and hook contracts.
**Verdict:** APPROVED

## Feasibility

Verified at 11c0c32003, 99% confidence. FR-1, FR-2 and FR-4 use provider-independent static Git assets and the existing explicit bookkeeping marker. Git's temporary index and NUL-delimited paths preserve selection and unusual names. FR-3 and FR-5 require common installation and explicit override handling, confirmed by the isolated Git probe in the ADR. FR-6 uses the existing admission routes and an approved per-project migration. Re-registration is the recovery action. No remote service, schema or history rewrite is needed. Keep Git metadata private to each repository and treat the registry write as the last fallible publication step.

## Complexity

Large. Estimate 13 tasks across policy, managed entry, ordinary delegates, configuration resolution, reversible adoption and admission. Below the 20-task split threshold. One coherent delivery keeps admission from claiming protection before all entry paths work.

## Alignment

ADR-003 D1–D8 keeps one writer and canonical registry identity. The July 9 attribution decision D2 and August 7 protected-artifact decisions D1–D3 remain scoped to their own controls. Preparation alone never changes the primary checkout's settings. Registration separately installs runtime protection. September 23 Git guard D11–D14 still owns branch and push protection only in managed worktrees. October 24 operator routing keeps precedence over ordinary work after the runtime check. No new provider surface.

Use the static exports in git-hook-assets.ts and executable provision in worktree-prepare.ts as the basis for the new policy. Retain static source with no interpolated runtime values and verification on wiring failure. Existing hard-coded common-hook chaining works only for prepared paths. Ordinary checkout delegation needs a distinct saved target. Reuse the registry-cli.ts and worktree-prepare.ts local Git and filesystem boundaries under the November 7 external boundary registry, decisions 2–6. Their git, process and filesystem entries are already admitted by boundary-allowlist.txt. Keep new policy and orchestration modules free of direct external imports. Supply required narrow operations through those existing boundaries. No new external dependency, port migration or allowlist entry.

## Domain Integrity

Parse checkout descriptors into inherited, explicit ordinary and verified managed variants. Keep the original project destination distinct from the installed directory. Reject ambiguous paths before mutation. Represent activation as unchanged, installed or refused, with exhaustive handling and recovery information. On-disk Git config, hook assets and protected local installation data are authoritative. No in-memory production store or telemetry side channel.

## Wiring Surface

| Surface | Production caller |
|---|---|
| Static runtime policy and ordinary delegates in git-hook-assets.ts | Ordinary admission and managed commit hooks invoked by Git |
| Managed hook installation in worktree-prepare.ts | Existing prepareWorktree and operator-round wiring, plus refresh of verified managed commit hooks during adoption |
| Checkout selection and reversible activation in runtime-commit-guard.ts | Both registry-cli.ts admission routes before upsertProject |
| Project migration | Consumer updater re-registers the current registered project with approval |

The advisory overlap scan found documentation only for four sibling specs covering review adjudication, clean-pass settlement, lap limits and resealing. The policy module is new. No prerequisite identified.

## Risks

| Risk | Type | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Shared overrides hide existing checks | Integration | Medium | High | Capture effective targets by scope and exercise real linked checkouts and vetoes |
| Concurrent or failed refresh leaves stale installation | Data | Medium | High | Lock by common directory, verify before replacement, restore only owned changes, retry safely |
| Hook targets or staged names become shell source | Security | Low | High | Static source, data-only targets, quoted argv and NUL records |
| Path scan reads an unrelated index | Technical | Medium | High | Exercise partial commits with Git's candidate index |
| Repeated scans delay commits | Performance | Low | Medium | Limit scans to cached changed names, no history walk or network |

## ADRs Created

adr-2026-12-24-runtime-path-commit-guard defines the previously uncovered integration between registration, ordinary Git hooks and managed provisioning. No prior ADR is superseded.
