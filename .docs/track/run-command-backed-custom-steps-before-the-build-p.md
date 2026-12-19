# Track: Run command-backed custom steps before the BUILD pre-check

Track: product

Scope boundary: Project-defined commands before the BUILD pre-check at both exits, without model dispatch. Optional commits may include only regular tracked files already changed by the feature or active child relative to its parent. Reject the whole commit on any other visible change. Preserve protection, retry and reporting. Independent diagnostics and repository adoption are separate work.

Project owners gain an opt-in way to perform deterministic repairs before validation. This changes observable configuration and BUILD behavior.
