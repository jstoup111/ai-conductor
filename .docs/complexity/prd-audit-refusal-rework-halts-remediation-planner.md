# PRD refusal rework

Tier: S

One internal schema already drives both the provider request and rendered shape.
Its disjoint rows can express exactly the existing reconciliation rules. Current
validation, retry feedback and routing remain authoritative. This needs one focused
engine task, no storage migration, new integration or new architectural decision.
Changing the native schema rules out a hotfix.
