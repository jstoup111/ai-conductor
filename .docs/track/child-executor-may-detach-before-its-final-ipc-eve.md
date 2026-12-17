# Track: Keep final child events through IPC drain (#3650)

Track: technical

Scope boundary: Cover all three outcomes of jstoup111/ai-conductor#3650. Keep the existing event delivery path open through the final messages, honor the current teardown allowance, and reject events after collection. Preserve the normal outcome handshake, dispatch ownership, event schema and telemetry projection rules.

This corrects the internal ordering of child collection. It adds no operator controls or new observable surface.
