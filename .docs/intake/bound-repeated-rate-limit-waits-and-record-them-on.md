# Intake origin: bound-repeated-rate-limit-waits-and-record-them-on

Source-Ref: jstoup111/ai-conductor#3545
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3545 digest=08ffa071f79a10379d6ed77abb0fe694aea885787e8431086d8069605f030b6e >>>
## Desired outcome

- A Claude step that finishes with a well-formed result is judged on that result even when its text quotes `usage limit reached`, `429`, or `rate limit`. A `prd_audit` like the one above produces its verdict (pass, or FIXABLE routed back to build) on the first run.
- A genuine Claude session or usage-limit notice still classifies as a rate limit and waits, as it does today, and the existing limit-notice regression fixtures still pass.
- When a step is treated as rate-limited, the event spine and the daemon log record a `rate_limit` event, so the operator sees a wait and not a generic failure.
- A step that is classified as rate-limited again and again without ever producing a result stops after a bounded number of waits. It then halts with a reason that names the step and the repeated limit classification, and it does not wait forever.
- A Claude step that exits non-zero for an unrelated reason is not classified as rate-limited just because its output quotes `rate limit`, `429`, or `overloaded`. The plain rate-limit signature (`RATE_LIMIT_RE`) matches only CLI/API-owned error text, the same way #3546 anchored the session-limit and out-of-credits signatures; genuine 429/overloaded errors still classify as rate limits.
<<< END INBOUND >>>
