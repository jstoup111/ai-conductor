# Track: PRD audit forgets its prior laps' findings and dispositions

Track: technical

Scope boundary: PRD audit only (#2440), as the operator approved on 2026-12-13 (approach A). In scope: a dedicated, engine-written, versioned lap-history artifact beside the PRD verdict; one lap record per audit attempt holding its criterion findings, its no-owner (NC) findings, each finding's disposition, and the repair tasks admitted for it; a lap-recorded event on the existing spine; a new `laps` part of the reviewer's existing `history` input, identical for Claude and Codex. Excluded: reconciling a current finding against a prior one (#3126), recovery when history is missing, corrupt, ambiguous or over a limit beyond failing closed as today (#3128), per-criterion verdict reuse (#2069), any `prd_audit` domain in the shared remediation case store, as-built review (already shipped under #2748 and #3127), and cross-gate use of this history (#2441). Carried history never changes the gate's own decision and grants no approval.

Internal engine behavior of a review gate; it carries no product-facing requirement, matching the technical track of the sibling as-built and build_review history specs. The track was decided under the unattended spec-ahead run and awaits the operator's review of the spec PR.
