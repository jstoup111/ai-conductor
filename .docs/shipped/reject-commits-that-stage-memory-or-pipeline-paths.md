---
slug: reject-commits-that-stage-memory-or-pipeline-paths
spec_hash: a531463e66eef204e9a4529701d03d1569e1665f1bb69a4b4e103b7dea289b94
pr: https://github.com/jstoup111/ai-conductor/pull/3902
shipped: 2026-12-27
engine_version: 20261224T214949Z-4d195da28ebc
findings:
  - gate: architecture_review_as_built
    finding: "as-built:9c754f69-8849-49b9-963c-b4b5a65963f6:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-24-runtime-path-commit-guard decision 4"
    outcome: remediated
    summary: "Verified from source: callback rechecks are incomplete. Managed pre-commit delegates at git-hook-assets.ts:418 without a subsequent runtime check; its prepare-commit-msg guard runs before the common prepare-commit-msg callback, which also has no subsequent check. Ordinary runtimeGuardWrapper in worktree-prepare.ts:830 similarly checks prepare-commit-msg only before delegation. A successful applicable prepare-commit-msg callback can stage a reserved path after the last guard. Add the required post-callback checks to both renderers."
  - gate: architecture_review_as_built
    finding: "as-built:9c754f69-8849-49b9-963c-b4b5a65963f6:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-24-runtime-path-commit-guard decision 2"
    outcome: remediated
    summary: "Verified from source: prepared adoption at worktree-prepare.ts:1080 calls writeGitHooksAndWire, whose writer at lines 690–700 also replaces reference-transaction and pre-push and writes the Git wrapper. D2 restricts registration refresh to owned commit hooks; use a bounded commit-hook refresh rather than full preparation."
  - gate: architecture_review_as_built
    finding: "as-built:9c754f69-8849-49b9-963c-b4b5a65963f6:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-24-runtime-path-commit-guard decision 5"
    outcome: remediated
    summary: "Verified from source: prepared refresh at worktree-prepare.ts:1080 uses direct writeFile replacements at lines 677–695, without staged atomic replacement, symlink rejection, or recovery records. Adoption rollback records only configuration changes, so a partial prepared refresh cannot restore overwritten executable assets. Apply the approved reversible installation contract to this branch."
  - gate: architecture_review_as_built
    finding: "as-built:dbb96b75-244f-409a-b180-fa0439056fc4:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-24-runtime-path-commit-guard decision 5"
    outcome: remediated
    summary: "The prior reversible-refresh finding remains partially unresolved. rejectRuntimeGuardSymlinkPath stops at the first existing non-symlink entry instead of checking its ancestors. Consequently, the newly added prepared-refresh and ordinary asset-replacement paths can write through a symlinked ancestor when the immediate hooks directory already exists. For example, a symlinked checkout/.pipeline containing an existing git-hooks directory passes rejectRuntimeGuardSymlinkTarget. Check every directory component below the owning checkout or common Git directory before snapshotting and replacing assets. Existing tests cover a symlinked hook file and immediate hooks directory, but not this ancestor case. This is assessment of the prior D5 repair, not a new finding against unchanged behavior."
---

## Cost
input: 3578869
output: 549971
cache_read: 75083806
cache_creation: 3112781
cost_usd: 57.1964
dispatches: 76
retries: 15
halts: 3
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 3578635, output: 338584, cache_read: 62739383, cache_creation: 0, cost_usd: 25.5966, dispatches: 52, cost_unmetered: 0
  claude: input: 234, output: 211387, cache_read: 12344423, cache_creation: 3112781, cost_usd: 31.5998, dispatches: 24, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","c732c18b-5085-44fd-bb03-e887896116d6","lifecycle-step","finish"]

## Build Review
laps_to_pass: 5
skipped: 8
cache_hits: 0
infrastructure_failures: 1
rubrics:
  eventSpine: failures: 0, judged: 7
  implementationQuality: failures: 7, judged: 7
  security: failures: 0, judged: 7
  testQuality: failures: 5, judged: 6
skip_reasons:
  paths-unmatched: 8
