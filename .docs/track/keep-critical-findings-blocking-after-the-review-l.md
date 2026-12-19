# Track: Keep critical findings blocking after the review lap limit

Track: technical

Scope boundary: #3749 changes the engine's existing review policy for installed projects. The operator selected A on 2026-12-19. After the existing limit, only critical findings still qualify by default. Each built-in or custom rubric can override that threshold. Apply the stricter of the ordinary and post-limit floors and keep normal handling for repeats and recurrences. Document the default and override. Keep lap counting, severity grading, confidence, case identity, ordinary adjudication and unlimited rubrics unchanged.

This provider-neutral gate policy follows the technical track used by the original blocking-lap limit. No skill changes. README and the configuration reference are the consumer documentation surfaces.

## Verify-Claims Ledger

Verified 100% at 763c9e3bcd in build-review-aggregate.ts and build-review-effective.ts. Both classifiers currently demote every otherwise unresolved finding after the cap. The severity ADR D8 and mixed-lap ADR D7 require that behavior and need amendments. The issue reports one critical finding among 164 across all laps. That sample does not predict the post-limit distribution. No unconfirmed load-bearing assumptions. CLEAR.
