# Track for bounded retries after partial build review repairs

Track: technical

Scope boundary: The operator chose A for #3519. An explicit, reasoned judgment that an attempted open case has narrowed can earn another normally charged repair. Count the original and every linked applied repair toward the existing three-attempt limit. At exhaustion retain actionable recovery. Report each grant with case identity and attempt number through the existing event stream.

Preserve the current handling of unchanged and undeclared open repeats, resolved cases, acceptance, unrelated findings and other budgets. Multi-case recovery after an operator intervention belongs to #3732.

This changes the internal build review adjudication contract and its evidence. Stories own acceptance criteria, following the resolved-case precedent in #3362.
