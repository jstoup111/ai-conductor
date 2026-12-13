# Track: Preserve valid reviews across rebases and restacks

Track: technical

Scope boundary: Cover ordinary rebases and stacked restacks. Preserve passed build reviews, PRD audits and as-built architecture reviews when the engine can prove their inputs remain valid. Recheck affected hunks, criteria and components when inputs overlap. Reopen the relevant review when the engine cannot establish safe reuse or its review policy changes. Keep the existing test-suite proof and recorded drift rules.

The shared engine owns this decision across providers. It changes internal review scheduling and evidence validation without adding a new operator workflow.
