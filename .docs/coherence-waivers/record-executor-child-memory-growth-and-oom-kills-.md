Waives: outcome-1, outcome-2, outcome-4

Rationale: PR #3776 (merged 2026-12-13) delivered outcome 1 before this spec was written: the boundary fingerprint now hashes in bounded memory. For outcome 2 the operator decided on 2026-12-13 that release binaries under Codex provider state stay fully fingerprinted and that no exclusion changes; #3776 already removed the memory cost. Outcome 4 describes fingerprint behavior this spec does not change. This spec delivers outcome 3 and the operator's added requirement that out-of-memory kills be recorded.
