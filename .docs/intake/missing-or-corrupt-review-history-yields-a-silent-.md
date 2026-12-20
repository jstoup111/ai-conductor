# Intake origin: missing-or-corrupt-review-history-yields-a-silent-

Source-Ref: jstoup111/ai-conductor#3128
Owner: jstoup111

## Desired outcome

- For both PRD audit and as-built review, missing, corrupt, ambiguous or over-limit history produces an explicit result naming which history was unavailable and why.
- That result is never a passing verdict, and it never invents continuity with prior laps.
- The operator has a recovery path, for example rebuilding history from committed evidence or deliberately proceeding without it, and the choice is recorded.
- Fresh history, on a feature's first lap, is distinguishable from lost history.
