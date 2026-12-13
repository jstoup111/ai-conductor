# Track: A provider turn can hang forever: no watchdog, no halt, no signal

Track: technical

Scope boundary: an opt-in, default-off rule that ends one provider attempt when it has shown both
no output and near-zero CPU growth in the engine's own child process tree for a configured time,
after a warning, for every provider step that runs under provider lifecycle supervision. The ended
attempt fails with the reason `provider-timeout` and takes the ordinary failed-attempt path. With
the setting absent nothing changes.
Excluded: a dashboard or `daemon status` field for the stall (the warning is a daemon log line and
a spine event); provider dispatch that does not run under lifecycle supervision; changing the
build active-stall bound or the preparation timeout; documentation under `docs/`, which the
`maintain-documentation` gate owns.

Engine dispatch, configuration and one event; no product requirements, so acceptance criteria live
in stories. Source: intake jstoup111/ai-conductor#1455. The operator approved this approach on
2026-12-13, including the amendment to
`adr-2026-07-30-provider-preparation-lifecycle-supervision`.
