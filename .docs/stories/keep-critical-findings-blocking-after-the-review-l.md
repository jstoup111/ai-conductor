**Status:** Accepted

# Post-limit review severity

Technical track, #3749. Findings in the examples satisfy confidence and scope requirements and lack prior settlements unless specified.

## Story 1: Configure a severity floor

As an operator, I want the configuration reference to tell me which findings can still block each rubric after its limit.

### Acceptance Criteria

#### Happy Path
- Given a built-in or custom rubric, when its post-limit floor is omitted or set to major, then the resolved floor is critical or major respectively and the configuration reference documents the default and override.

#### Negative Paths
- Given an invalid post-limit severity on either rubric type, when loading configuration, then validation fails naming the offending field.

### Done When
- [ ] the resolved floor is critical or major respectively and the configuration reference documents the default and override.
- [ ] validation fails naming the offending field.

## Story 2: Keep severe findings actionable

As an operator, I want blocking findings to retain the same review safeguards on later laps.

### Acceptance Criteria

#### Happy Path
- Given a built-in or custom rubric past its limit with default floors, when fresh critical and major findings are judged together, then only critical remains unresolved and major is advisory.
- Given a limited rubric with ordinary floor minor and post-limit floor major, when fresh major and minor findings are judged, then major remains unresolved and minor is advisory.

#### Negative Paths
- Given an ordinary floor of critical and a post-limit floor of major, when a major finding arrives after the limit, then it stays advisory under the ordinary floor.

### Done When
- [ ] only critical remains unresolved and major is advisory.
- [ ] major remains unresolved and minor is advisory.
- [ ] it stays advisory under the ordinary floor.

## Story 3: Report the real blockers

As an operator, I want to distinguish the findings that can still halt review from those that have become advisory.

### Acceptance Criteria

#### Happy Path
- Given two earlier blocking implementation quality laps, when a new lap reports fresh critical and major findings under defaults, then the effective verdict fails and only major is reported as lap-limit advisory by the verdict event and findings CLI.
- Given a previously joined lap with a major post-limit floor, when the override changes to critical and the saved lap is read back, then its otherwise unresolved major finding still blocks.

#### Negative Paths
- Given a post-limit critical finding meeting the ordinary recurrence halt conditions under defaults, when reviewed again, then the normal recurrence halt still occurs.

### Done When
- [ ] the effective verdict fails and only major is reported as lap-limit advisory by the verdict event and findings CLI.
- [ ] its otherwise unresolved major finding still blocks.
- [ ] the normal recurrence halt still occurs.
