# Complexity for #3708

Tier: L

A single staged-path policy must survive three independent boundaries. Existing and newly registered projects need a safe way to adopt it outside the prepared worktree. Project hooks must retain their behavior, including checkout-specific overrides. Prepared worktrees also have stack routing, engine bookkeeping and existing artifact protection. Repairing or refusing incomplete adoption safely requires integration tests across registration, local Git and worktree preparation, plus a real consumer migration. The operator accepted this broader scope and Large tier.
