# Complexity: every PLAN_GAP halts, and finish-fence re-opens are capped

Tier: M

## Rationale

- Three coupled engine changes in three modules: the PRD-audit `PLAN_GAP` route in
  `conductor.ts`, the retired configuration key in `config.ts`, and the finish validation fence
  in `conductor.ts`.
- Removes one routing branch and one configuration read, adds one new halt path (the fence
  cap), and changes when a durable ledger entry is charged.
- Amends one decision of one approved ADR and the requirement and story text on main that
  stated the removed behaviour. That needs an alignment review and a conflict check.
- No new module, service, dependency, or persisted schema. No CLI flag, hook, or `settings.json`
  change; the retired harness-configuration key keeps loading.
- Not Small: three behaviours, an ADR amendment, a new halt, and more than two focused tests.
  Not Large: one route, one configuration key, and one loop branch, with no new state machine.
- Operator confirmed tier M on 2026-12-13.
- Expected story count: 2.
