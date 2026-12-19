# Intake origin: keep-critical-findings-blocking-after-the-review-l

Source-Ref: jstoup111/ai-conductor#3749
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3749 digest=51ae5dc327054d9cc0214676fb7edd4ad5a86f56acce28a5e60f36c91bd361d6 >>>
## Desired outcome

- An explicit, recorded decision (ADR amendment) on what a rubric's findings do once it passes `max_blocking_laps`: all advisory (status quo), or only findings below a configured post-limit floor advisory.
- If a floor is chosen: a finding at or above it still blocks after the limit, while findings below it are advisory, and the default and per-rubric override are documented in the configuration reference.
- The decision accounts for how it interacts with the existing `min_severity` threshold and with repeat/recurrence halts for findings that keep blocking.
<<< END INBOUND >>>
