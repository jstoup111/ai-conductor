# Track: Explain unexpected supervisor exits

Track: product

Scope boundary: jstoup111 approved M and option A for #3763. Capture fatal conditions, exception stacks and unhandled rejections after the supervisor acquires the lock, including restart failures before release. Link the exit witness and make the last failure intelligible in daemon status after restart.

Operator-approved waiver (2026-12-19) for all three desired outcomes before lock acquisition. Preserve startup diagnostics and avoid attributing another launch to the live owner. External kills remain retrospective.

Operator-facing status gains a reason that survives daemon restart, warranting explicit product requirements.
