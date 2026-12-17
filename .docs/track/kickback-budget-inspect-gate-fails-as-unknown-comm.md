# Track: Actionable recovery command errors (#3315)

Track: product

Scope boundary: All three outcomes in jstoup111/ai-conductor#3315. Identify malformed kickback-budget arguments across inspect, raise and reset. Preserve valid behavior and the existing authority checks. No new filters, flags, budget semantics or changes to other commands.

Operators rely on the executable's diagnostics to recover stalled features. The existing public grammar resolves the choice in the issue. Reject --gate on inspect by name and retain inspection of every applicable gate. A scoped inspection would change the approved grammar and output. Both alternatives are local to the command, but only a diagnostic correction preserves the existing contract.

Verified on d19de3f416. The August 29 operator-authorized budget decision D3 as amended on September 5 limits --gate to raise and reset. The executable reproduced the misleading unknown-command error and inline guidance. No unconfirmed assumptions remain.
