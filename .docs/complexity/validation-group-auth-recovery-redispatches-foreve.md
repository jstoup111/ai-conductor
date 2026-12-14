# Complexity: Bound auth recovery when readiness and real invocations disagree

Tier: M

The change touches two recovery call shapes in the conductor: the validation-group join and the serial step loop. Both must share one counting rule and one halt wording. It amends an approved decision that says recovery resumes normally once a readiness probe reports ready. The halt must leave state from which the feature resumes at the stopped step. There is no new service, datastore, configuration key or external integration. The estimate is three stories. The decision amendment and the two call shapes are the Medium signals. This matches the issue's size label.

Delivery: Single implementation PR.
