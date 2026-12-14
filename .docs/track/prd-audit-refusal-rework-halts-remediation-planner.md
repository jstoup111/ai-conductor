# Track for PRD refusal rework

Track: technical

Scope boundary: Deliver both outcomes of jstoup111/ai-conductor#3722 for the existing
gap planner. Encode the existing distinction between ordinary and as-built findings
in one static native schema and its rendered shape. Keep the validator's whole-plan
rejection, field diagnostics, retry limits, refusal admission checks and task routing.
There is no new operator workflow, persistence format or provider-specific behavior.

This corrects a shared engine contract. A prompt alone leaves illegal responses
available. A separate schema per dispatch conflicts with the approved static schema
and cannot by itself enforce the distinction within a mixed round.
