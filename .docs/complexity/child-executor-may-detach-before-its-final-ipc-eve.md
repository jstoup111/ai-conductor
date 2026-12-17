# Complexity: Drain final child events before collection (#3650)

Tier: S

One bounded ordering fix in the existing child executor and broker, with one technical story. No new models, external integration, authentication change, channel, public contract or dependency. The existing process lifecycle gains a bounded drain before detachment. This fits the small tier even counting that as a simple state machine.

The hotfix limit is insufficient. Separating immediate process cleanup from event delivery requires handling both exit orders, timeout cleanup, late messages and the live outcome handshake, with more than two focused checks.
