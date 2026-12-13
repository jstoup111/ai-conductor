# Complexity: A provider turn can hang forever: no watchdog, no halt, no signal

Tier: M

## Rationale

- Four engine seams change: configuration, the three built-in provider adapters' spawn
  notification, the shared provider lifecycle supervision boundary in the step runner, and the
  event union with its daemon log rendering.
- Two new small modules (a process-tree CPU sampler and the dead-turn monitor). No new service,
  dependency or persisted format.
- It amends an APPROVED ADR (`adr-2026-07-30-provider-preparation-lifecycle-supervision`), so
  architecture review is required.
- Not Small: more than two production files, a new configuration block and an ADR amendment.
- Not Large: one boundary owns the behaviour, the provider process is a direct child of the engine
  for all three built-in adapters, and no provider capability contract is added.

Operator confirmed Tier M on 2026-12-13. Source: intake jstoup111/ai-conductor#1455.
