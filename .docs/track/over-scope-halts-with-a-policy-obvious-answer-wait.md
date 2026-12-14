# Track: Apply explicit operator policy to over-scope findings

Track: product

Scope boundary: For #2204, automatically accept or refuse an OVER_SCOPE finding only when independently authorized, applicable operator policy determines the outcome. Cover explicit numeric limits, allowances, prohibitions, unambiguous accepted plan requirements and applicable prior decisions. Preserve human review for missing, ambiguous, conflicting or stale authority. A build cannot authorize its own expansion. Preserve the decision, rationale and supporting evidence.

Machinery validates authority and enforces limits. Constrained model judgment may establish whether an explicit requirement applies. Inferring unstated rules or broader intent is outside this change.

This changes when operators must intervene and when the harness may act on their behalf.
