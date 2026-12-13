# Intake origin: a-rebase-onto-unrelated-main-changes-re-opens-ever

Source-Ref: jstoup111/ai-conductor#3750
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3750 digest=f4a18c5e77844768fee6d2f0b6efde97fb3ff820b36df3f914f1280e521b066c >>>
## Desired outcome

- After a rebase that brings in main changes not overlapping the feature's changed paths or reviewed hunks, previously passed verdicts carry forward and those gates are not re-opened.
- When main changes do overlap, only the affected hunks or criteria are re-reviewed (delta review), not the whole feature.
- test_suite still re-proves the merged result, or there is an explicit, recorded rule for when a passed suite verdict carries over.
- Negative path: a rebase that changes content the feature touches, or the engine/rubric version, still re-reviews what changed and never silently keeps a stale verdict (cf. #1839).
<<< END INBOUND >>>
