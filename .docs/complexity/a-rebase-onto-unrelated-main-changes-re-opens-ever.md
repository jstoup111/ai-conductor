# Review reuse across rebases and stacked restacks

Tier: L

The change spans multiple state machines. Ordinary rebases and stacked child restacks must reach consistent decisions after replay, interruption and resume. Reviewers must distinguish a valid prior pass from a partial review and a required full review. An incorrect decision could let stale evidence reach finish.

The estimate covers at least eight evidence models across replay identity, replay comparison, gate candidates, invalidation decisions, preserved verdicts, review scope, criterion evidence and component evidence. These are logical inputs and outputs, not a requirement for new storage. Expect roughly 10–15 stories across the two workflows, three review gates, suite safeguards and recovery. No new external integration or authorization model is expected. The model and state-machine signals tie the two Small signals, so the higher tier applies. Use full architecture review to reconcile the existing merge-base rule with evidence-based reuse.
