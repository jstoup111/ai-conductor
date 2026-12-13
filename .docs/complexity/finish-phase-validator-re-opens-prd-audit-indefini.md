# Complexity: a recorded PLAN_GAP satisfies prd_audit, and finish-fence re-opens are capped

Tier: M

## Rationale

- Two coupled corrections in two engine modules: the PRD-audit settlement rule in
  `artifacts.ts` (gate predicate, stale-evidence preservation, gap classification) and the
  finish validation fence in `conductor.ts`.
- Adds one new halt path (the fence cap) and changes when a durable ledger entry is charged.
  That touches loop bounding and halt behaviour, so it needs an alignment review against the
  publication-fence and kickback-bound decisions.
- No new module, service, dependency, persisted schema, CLI flag, hook, or settings key. No ADR
  is amended: both corrections bring the code into line with approved decisions.
- Not Small: two behaviours, more than fifteen production lines, a new halt, and more than two
  focused tests. Not Large: one gate predicate and one loop branch, no new state machine.
- Operator confirmed tier M on 2026-12-13.
- Expected story count: 2.
