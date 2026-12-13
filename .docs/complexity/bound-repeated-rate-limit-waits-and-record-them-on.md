# Complexity: bound repeated rate-limit waits and record them on every step path (#3545)

Tier: S

Rationale: four production files change — a new pure wait bound (`src/conductor/src/engine/rate-limit-wait-bound.ts`), the validation-group rate-limit branch
(`src/conductor/src/engine/group-core.ts`), the serial rate-limit branch
(`src/conductor/src/engine/conductor.ts`), and the Claude adapter's plain rate-limit signature
(`src/conductor/src/execution/claude-provider.ts`). No models, external integrations, or auth. The
`rate_limit` event already exists in the `ConductorEvent` union and is already rendered by the
daemon log and terminal renderer, so no event schema is added. The bound adds one counter to an
existing retry loop rather than a state machine. Expected stories: 3 (24 criteria, 8 tasks). The bound is recorded by
amending the existing APPROVED `adr-2026-07-05-daemon-rate-limit-episode-coordinator` in place
(decision 3) rather than a new ADR, so no architecture review is needed. The issue's size label is
S and the operator's issue comment scopes the remainder as a Small spec. Per tier rules:
architecture-diagram, architecture-review, conflict-check, and coherence-check are skipped.
